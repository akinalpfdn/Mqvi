import Accelerate
import CoreVideo

/// Scales a screen share's frames to the size the user picked. The SDK sends a broadcast at the size iOS
/// captures it. On the processor: iOS refuses the graphics card to an app in the background, which is
/// where a share runs.
final class ShareScaler {
    private let shortSide: Int
    private var pool: CVPixelBufferPool?
    private var poolSize = (width: 0, height: 0)

    init(shortSide: Int) { self.shortSide = shortSide }

    /// The frame's own shape with a smaller side of at most `shortSide`, in the even sizes encoders take.
    static func size(width: Int, height: Int, shortSide: Int) -> (width: Int, height: Int) {
        let short = min(width, height)
        guard short > shortSide else { return (width & ~1, height & ~1) }
        return ((width * shortSide / short) & ~1, (height * shortSide / short) & ~1)
    }

    /// Nil when the frame is to be sent as it is: small enough already, or not in a format this scales.
    func scale(_ frame: CVPixelBuffer) -> CVPixelBuffer? {
        let width = CVPixelBufferGetWidth(frame), height = CVPixelBufferGetHeight(frame)
        guard min(width, height) > shortSide,
              CVPixelBufferGetPixelFormatType(frame) == kCVPixelFormatType_32BGRA else { return nil }
        let size = Self.size(width: width, height: height, shortSide: shortSide)
        guard let output = makeBuffer(size),
              CVPixelBufferLockBaseAddress(frame, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(frame, .readOnly) }
        guard CVPixelBufferLockBaseAddress(output, []) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(output, []) }
        var source = Self.image(frame, width, height)
        var target = Self.image(output, size.width, size.height)
        guard vImageScale_ARGB8888(&source, &target, nil, vImage_Flags(kvImageNoFlags)) == kvImageNoError else { return nil }
        return output
    }

    private static func image(_ buffer: CVPixelBuffer, _ width: Int, _ height: Int) -> vImage_Buffer {
        vImage_Buffer(data: CVPixelBufferGetBaseAddress(buffer), height: vImagePixelCount(height),
                      width: vImagePixelCount(width), rowBytes: CVPixelBufferGetBytesPerRow(buffer))
    }

    private func makeBuffer(_ size: (width: Int, height: Int)) -> CVPixelBuffer? {
        if pool == nil || poolSize != size {
            pool = nil
            CVPixelBufferPoolCreate(nil, nil, [
                kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey: size.width, kCVPixelBufferHeightKey: size.height,
                kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]
            ] as CFDictionary, &pool)
            poolSize = size
        }
        guard let pool else { return nil }
        var buffer: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &buffer)
        return buffer
    }
}
