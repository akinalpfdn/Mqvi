import CoreImage
import CoreVideo
import Metal
import Vision

/// What stands behind the person on camera.
enum CameraBackground {
    case blur
    /// The same room drawn for both ways of holding the phone.
    case image(landscape: CIImage, portrait: CIImage)
}

/// Where a frame is computed. iOS refuses the graphics card to an app in the background, which is
/// where a camera keeps running behind picture in picture.
enum CompositorPower {
    case graphics, processor
}

/// Finds the person: white where they are, black behind them, upright.
protocol PersonSegmenting: AnyObject {
    func mask(of frame: CVPixelBuffer, orientation: CGImagePropertyOrientation) -> CVPixelBuffer?
}

final class VisionSegmenter: PersonSegmenting {
    private enum Unit { case any, neural, processor }

    private var unit: Unit
    private var request: VNGeneratePersonSegmentationRequest
    private let handler = VNSequenceRequestHandler()

    init(power: CompositorPower) {
        unit = power == .graphics ? .any : .neural
        request = Self.makeRequest(on: &unit)
    }

    /// Falls back to the processor where the wanted unit does not exist or cannot be asked for.
    private static func makeRequest(on unit: inout Unit) -> VNGeneratePersonSegmentationRequest {
        let request = VNGeneratePersonSegmentationRequest()
        // The fast level is a quarter as detailed: its steps left slivers of the room around the person.
        request.qualityLevel = .balanced
        request.outputPixelFormat = kCVPixelFormatType_OneComponent8
        guard unit != .any else { return request }
        guard #available(iOS 17.0, macOS 14.0, *) else {
            unit = .processor
            request.usesCPUOnly = true
            return request
        }
        let stages = (try? request.supportedComputeStageDevices) ?? [:]
        if unit == .neural, !(stages[.main] ?? []).contains(where: { if case .neuralEngine = $0 { return true } else { return false } }) {
            unit = .processor
        }
        for (stage, devices) in stages {
            let chosen = devices.first {
                switch $0 {
                case .neuralEngine: return unit == .neural && stage == .main
                case .cpu: return unit == .processor || stage != .main
                default: return false
                }
            }
            if let chosen { request.setComputeDevice(chosen, for: stage) }
        }
        return request
    }

    func mask(of frame: CVPixelBuffer, orientation: CGImagePropertyOrientation) -> CVPixelBuffer? {
        do {
            try handler.perform([request], on: frame, orientation: orientation)
            return request.results?.first?.pixelBuffer
        } catch {
            guard unit == .neural else { return nil }
            unit = .processor
            request = Self.makeRequest(on: &unit)
            return mask(of: frame, orientation: orientation)
        }
    }
}

/// Puts a background behind the person. It answers nil whenever it cannot, and never the frame it
/// was given: the caller drops the frame, so the room is never sent by accident. The SDK's own blur
/// passes frames through until its mask is ready and reuses one mask for three frames.
final class BackgroundCompositor {
    /// Matches the web's visible blur: about 22 pixels on a picture 720 pixels high.
    private static let blurShare: CGFloat = 22.0 / 720
    /// The blur hides detail anyway, so it is computed on a quarter of the size.
    private static let blurScale: CGFloat = 0.25

    private let context: CIContext
    private let segmenter: PersonSegmenting
    private var pool: CVPixelBufferPool?
    private var poolSize = CGSize.zero

    /// Nil when the device has no graphics card to draw with.
    init?(power: CompositorPower, segmenter: PersonSegmenting? = nil) {
        switch power {
        case .graphics:
            guard let device = MTLCreateSystemDefaultDevice() else { return nil }
            context = CIContext(mtlDevice: device, options: [.cacheIntermediates: false])
        case .processor:
            context = CIContext(options: [.useSoftwareRenderer: true, .cacheIntermediates: false])
        }
        self.segmenter = segmenter ?? VisionSegmenter(power: power)
    }

    /// `orientation` is how the frame has to be turned to stand upright; the result keeps the
    /// frame's own layout, so it is turned by the same amount for display.
    func compose(_ frame: CVPixelBuffer, orientation: CGImagePropertyOrientation, over background: CameraBackground) -> CVPixelBuffer? {
        guard let maskBuffer = segmenter.mask(of: frame, orientation: orientation) else { return nil }
        let source = CIImage(cvPixelBuffer: frame)
        let person = source.oriented(orientation).atOrigin
        let bounds = person.extent
        let rawMask = CIImage(cvPixelBuffer: maskBuffer).samplingLinear()
        guard !bounds.isEmpty, !rawMask.extent.isEmpty else { return nil }
        let mask = rawMask.transformed(by: CGAffineTransform(
            scaleX: bounds.width / rawMask.extent.width, y: bounds.height / rawMask.extent.height)).cropped(to: bounds)

        let behind: CIImage
        switch background {
        case .blur: behind = blurred(person, without: mask)
        case let .image(landscape, portrait): behind = (bounds.width > bounds.height ? landscape : portrait).filling(bounds)
        }
        let composed = person.applyingFilter("CIBlendWithMask", parameters: [
            kCIInputBackgroundImageKey: behind, kCIInputMaskImageKey: mask
        ])
        let output = composed.oriented(orientation.inverse).atOrigin
        guard let target = makeBuffer(size: source.extent.size) else { return nil }
        let destination = CIRenderDestination(pixelBuffer: target)
        destination.colorSpace = source.colorSpace ?? CGColorSpace(name: CGColorSpace.sRGB)
        do {
            // Waiting is what reports a refused graphics card; the buffer would hold an old picture.
            _ = try context.startTask(toRender: output, to: destination).waitUntilCompleted()
        } catch {
            return nil
        }
        if let space = destination.colorSpace { CVBufferSetAttachment(target, kCVImageBufferCGColorSpaceKey, space, .shouldPropagate) }
        return target
    }

    /// The room is blurred without the person in it, or their colours would glow around them.
    private func blurred(_ frame: CIImage, without mask: CIImage) -> CIImage {
        let bounds = frame.extent
        let scale = Self.blurScale
        let shrink = CGAffineTransform(scaleX: scale, y: scale)
        let radius = min(bounds.width, bounds.height) * Self.blurShare * scale
        let small = frame.transformed(by: shrink)
        let room = CIImage.empty().applyingFilter("CIBlendWithMask", parameters: [
            kCIInputBackgroundImageKey: small, kCIInputMaskImageKey: mask.transformed(by: shrink)
        ])
        func soften(_ image: CIImage) -> CIImage {
            image.clampedToExtent().applyingGaussianBlur(sigma: radius).cropped(to: small.extent)
        }
        // Where the person covers everything within reach there is no room to spread; any blur will do.
        let filled = soften(room.cropped(to: small.extent)).unpremultipliedAndOpaque.composited(over: soften(small))
        return filled.transformed(by: shrink.inverted()).cropped(to: bounds)
    }

    /// A fresh buffer per frame: the encoder may still be reading the one before.
    private func makeBuffer(size: CGSize) -> CVPixelBuffer? {
        if pool == nil || poolSize != size {
            let attributes: [CFString: Any] = [
                kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey: Int(size.width), kCVPixelBufferHeightKey: Int(size.height),
                kCVPixelBufferMetalCompatibilityKey: true, kCVPixelBufferIOSurfacePropertiesKey: [CFString: Any]()
            ]
            pool = nil
            CVPixelBufferPoolCreate(nil, nil, attributes as CFDictionary, &pool)
            poolSize = size
        }
        guard let pool else { return nil }
        var buffer: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &buffer)
        return buffer
    }
}

private extension CIImage {
    var atOrigin: CIImage {
        extent.origin == .zero ? self : transformed(by: CGAffineTransform(translationX: -extent.minX, y: -extent.minY))
    }

    /// Partly covered pixels count in full as soon as there is any room in them to go by.
    var unpremultipliedAndOpaque: CIImage {
        let alpha = applyingFilter("CIColorMatrix", parameters: ["inputAVector": CIVector(x: 0, y: 0, z: 0, w: 8)])
            .applyingFilter("CIColorClamp")
        // The color matrix divides by the alpha itself; doing it before as well made the edges glow.
        return applyingFilter("CIColorMatrix", parameters: ["inputAVector": CIVector(x: 0, y: 0, z: 0, w: 0),
                                                            "inputBiasVector": CIVector(x: 0, y: 0, z: 0, w: 1)])
            .applyingFilter("CIBlendWithAlphaMask", parameters: [
                kCIInputBackgroundImageKey: CIImage.empty(), kCIInputMaskImageKey: alpha
            ])
    }

    /// Covers `bounds` and keeps the proportions, cutting what is left over evenly.
    func filling(_ bounds: CGRect) -> CIImage {
        let scale = max(bounds.width / extent.width, bounds.height / extent.height)
        let sized = atOrigin.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        return sized.transformed(by: CGAffineTransform(
            translationX: bounds.midX - sized.extent.midX, y: bounds.midY - sized.extent.midY)).cropped(to: bounds)
    }
}

extension CGImagePropertyOrientation {
    /// A frame's clockwise rotation for display, in degrees.
    init?(rotation: Int) {
        switch rotation {
        case 0: self = .up
        case 90: self = .right
        case 180: self = .down
        case 270: self = .left
        default: return nil
        }
    }

    var inverse: CGImagePropertyOrientation {
        switch self {
        case .left: return .right
        case .right: return .left
        default: return self
        }
    }
}
