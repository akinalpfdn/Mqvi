@preconcurrency import AVFoundation
import CoreImage
import ImageIO

/// What lies on a video, in the pixels of the finished one, counted from its top left.
enum VideoLayer {
    /// As large as the video.
    case still(CIImage)
    /// Over and over while the video runs. `turn` is clockwise, in radians.
    case moving(MovingPicture, middle: CGPoint, size: CGSize, turn: CGFloat)
}

/// An animated picture, frame by frame.
struct MovingPicture {
    let frames: [CIImage]
    /// When each frame gives way to the next, in seconds from the beginning.
    let ends: [Double]

    /// Players take a frame that says less than this for one of a tenth of a second.
    private static let least = 0.011

    init?(data: Data) {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        var frames = [CIImage](), ends = [Double](), time = 0.0
        for index in 0..<CGImageSourceGetCount(source) {
            guard let frame = CGImageSourceCreateImageAtIndex(source, index, nil) else { continue }
            time += Self.delay(source, index)
            frames.append(CIImage(cgImage: frame))
            ends.append(time)
        }
        guard !frames.isEmpty else { return nil }
        self.frames = frames
        self.ends = ends
    }

    private static func delay(_ source: CGImageSource, _ index: Int) -> Double {
        let all = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any] ?? [:]
        let kinds = [(kCGImagePropertyWebPDictionary, kCGImagePropertyWebPUnclampedDelayTime),
                     (kCGImagePropertyGIFDictionary, kCGImagePropertyGIFUnclampedDelayTime),
                     (kCGImagePropertyPNGDictionary, kCGImagePropertyAPNGUnclampedDelayTime)]
        for (kind, key) in kinds {
            if let delay = (all[kind] as? [CFString: Any])?[key] as? Double { return delay < least ? 0.1 : delay }
        }
        return 0.1
    }

    func frame(at seconds: Double) -> CIImage {
        let within = max(0, seconds).truncatingRemainder(dividingBy: ends.last ?? 1)
        return frames[ends.firstIndex { within < $0 } ?? 0]
    }
}

struct VideoJob {
    var source: URL
    var file: URL
    /// The part that stays, in milliseconds.
    var startMs: Int
    var endMs: Int
    var sound: Bool
    /// Upright size of the source, and from its pixels to those of the result. Both count from the top left.
    var size: CGSize
    var matrix: CGAffineTransform
    var output: CGSize
    var videoBits: Int
    var audioBits: Int
    var layers: [VideoLayer]
}

/// Writes a video anew: shortened, cut, turned, with pictures on it, in H.264 and AAC, which every client plays. HDR becomes
/// ordinary colours, and nothing of what the camera wrote about the place goes along. The Android half is video/VideoRender.kt.
final class VideoRender: @unchecked Sendable {
    enum Failure: Error { case noPicture, unreadable }

    private static let framesPerSecond: Int32 = 30

    private let job: VideoJob
    private let work = DispatchQueue(label: "net.mqvi.video.render", qos: .userInitiated)
    private let lock = NSLock()
    private var isCancelled = false
    private var reader: AVAssetReader?

    init(_ job: VideoJob) { self.job = job }

    func cancel() {
        lock.withLock {
            isCancelled = true
            reader?.cancelReading()
        }
    }

    /// `onProgress` goes from 0 to 1. Leaves no file when it throws.
    func run(onProgress: @escaping @Sendable (Double) -> Void) async throws {
        do {
            try await write(onProgress)
        } catch {
            try? FileManager.default.removeItem(at: job.file)
            throw lock.withLock { isCancelled } ? CancellationError() : error
        }
    }

    private func write(_ onProgress: @escaping @Sendable (Double) -> Void) async throws {
        let asset = AVURLAsset(url: job.source)
        guard let picture = try await asset.loadTracks(withMediaType: .video).first else { throw Failure.noPicture }
        let start = CMTime(value: CMTimeValue(job.startMs), timescale: 1000)
        let length = CMTime(value: CMTimeValue(job.endMs - job.startMs), timescale: 1000)

        let reader = try AVAssetReader(asset: asset)
        reader.timeRange = CMTimeRange(start: start, duration: length)
        let frames = AVAssetReaderVideoCompositionOutput(videoTracks: [picture], videoSettings: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        ])
        frames.videoComposition = composition(of: asset, from: start)
        frames.alwaysCopiesSampleData = false
        reader.add(frames)

        let writer = try AVAssetWriter(outputURL: job.file, fileType: .mp4)
        writer.shouldOptimizeForNetworkUse = true
        let video = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: Int(job.output.width),
            AVVideoHeightKey: Int(job.output.height),
            AVVideoColorPropertiesKey: [
                AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
                AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2
            ],
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: job.videoBits,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel
            ]
        ])
        video.expectsMediaDataInRealTime = false
        writer.add(video)
        var pairs: [(AVAssetReaderOutput, AVAssetWriterInput)] = [(frames, video)]

        let sounds = job.sound ? try await asset.loadTracks(withMediaType: .audio) : []
        if !sounds.isEmpty {
            let from = AVAssetReaderAudioMixOutput(audioTracks: sounds, audioSettings: [
                AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 2,
                AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false
            ])
            from.alwaysCopiesSampleData = false
            reader.add(from)
            let to = AVAssetWriterInput(mediaType: .audio, outputSettings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC, AVNumberOfChannelsKey: 2, AVSampleRateKey: 44_100, AVEncoderBitRateKey: job.audioBits
            ])
            to.expectsMediaDataInRealTime = false
            writer.add(to)
            pairs.append((from, to))
        }

        try lock.withLock {
            if isCancelled { throw CancellationError() }
            self.reader = reader
        }
        guard reader.startReading() else { throw reader.error ?? Failure.unreadable }
        guard writer.startWriting() else {
            reader.cancelReading()
            throw writer.error ?? CocoaError(.fileWriteUnknown)
        }
        writer.startSession(atSourceTime: start)

        nonisolated(unsafe) var told = -1.0
        await withTaskGroup(of: Void.self) { group in
            for (index, pair) in pairs.enumerated() {
                nonisolated(unsafe) let (from, to) = pair
                group.addTask { [self] in
                    await pump(from, to) { time in
                        // The picture takes the time; the sound is quickly through.
                        guard index == 0 else { return }
                        let part = min(1, max(0, CMTimeSubtract(time, start).seconds / max(0.001, length.seconds)))
                        // A hundred times is often enough for whoever watches.
                        if part - told >= 0.01 {
                            told = part
                            onProgress(part)
                        }
                    }
                }
            }
        }
        guard reader.status == .completed else {
            writer.cancelWriting()
            throw reader.error ?? writer.error ?? Failure.unreadable
        }
        writer.endSession(atSourceTime: CMTimeAdd(start, length))
        await writer.finishWriting()
        if writer.status != .completed { throw writer.error ?? CocoaError(.fileWriteUnknown) }
    }

    private func pump(_ from: AVAssetReaderOutput, _ to: AVAssetWriterInput, _ onTime: @escaping (CMTime) -> Void) async {
        nonisolated(unsafe) let from = from, to = to, onTime = onTime
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            nonisolated(unsafe) var isOver = false
            to.requestMediaDataWhenReady(on: DispatchQueue(label: "net.mqvi.video.pump", target: work)) {
                while !isOver, to.isReadyForMoreMediaData {
                    if let sample = from.copyNextSampleBuffer(), to.append(sample) {
                        onTime(CMSampleBufferGetPresentationTimeStamp(sample))
                        continue
                    }
                    isOver = true
                    to.markAsFinished()
                    done.resume()
                }
            }
        }
    }

    private func composition(of asset: AVAsset, from start: CMTime) -> AVVideoComposition {
        let job = job
        let frame = CGRect(origin: .zero, size: job.output)
        let place = Self.fromBelow(job.matrix, job.size, job.output)
        let made = AVMutableVideoComposition(asset: asset) { request in
            // The edge is drawn on outwards: half a pixel of nothing there would be a dark line.
            var image = Self.placed(request.sourceImage.clampedToExtent(), by: place)
            for layer in job.layers {
                switch layer {
                case .still(let picture): image = picture.composited(over: image)
                case .moving(let picture, let middle, let size, let turn):
                    let now = picture.frame(at: CMTimeSubtract(request.compositionTime, start).seconds)
                    image = Self.onto(now, middle: middle, size: size, turn: turn, height: job.output.height).composited(over: image)
                }
            }
            request.finish(with: image.cropped(to: frame), context: nil)
        }
        made.renderSize = job.output
        made.frameDuration = CMTime(value: 1, timescale: Self.framesPerSecond)
        made.colorPrimaries = AVVideoColorPrimaries_ITU_R_709_2
        made.colorTransferFunction = AVVideoTransferFunction_ITU_R_709_2
        made.colorYCbCrMatrix = AVVideoYCbCrMatrix_ITU_R_709_2
        return made
    }

    private static func placed(_ image: CIImage, by transform: CGAffineTransform) -> CIImage {
        if #available(iOS 17, macOS 14, *) { return image.transformed(by: transform, highQualityDownsample: true) }
        return image.transformed(by: transform)
    }

    /// The same move in Core Image's own way of counting, from the bottom left.
    static func fromBelow(_ matrix: CGAffineTransform, _ from: CGSize, _ to: CGSize) -> CGAffineTransform {
        CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: from.height).concatenating(matrix)
            .concatenating(CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: to.height))
    }

    private static func onto(_ picture: CIImage, middle: CGPoint, size: CGSize, turn: CGFloat, height: CGFloat) -> CIImage {
        let own = picture.extent
        return placed(picture, by: CGAffineTransform(translationX: -own.midX, y: -own.midY)
            .concatenating(CGAffineTransform(scaleX: size.width / own.width, y: size.height / own.height))
            .concatenating(CGAffineTransform(rotationAngle: -turn))
            .concatenating(CGAffineTransform(translationX: middle.x, y: height - middle.y)))
    }
}

/// What the page has to know of a video before it can be worked on.
struct VideoFacts: Equatable {
    /// Upright.
    var width: Int
    var height: Int
    var durationMs: Int
    var hasSound: Bool
    /// H.264 and AAC: it plays everywhere as it is.
    var isPlain: Bool

    static func of(_ file: URL) async throws -> VideoFacts {
        let asset = AVURLAsset(url: file)
        guard let picture = try await asset.loadTracks(withMediaType: .video).first else { throw VideoRender.Failure.noPicture }
        let (natural, transform, formats) = try await picture.load(.naturalSize, .preferredTransform, .formatDescriptions)
        let seen = CGRect(origin: .zero, size: natural).applying(transform)
        let sounds = try await asset.loadTracks(withMediaType: .audio)
        var heard = [CMFormatDescription]()
        for sound in sounds { heard += try await sound.load(.formatDescriptions) }
        return VideoFacts(
            width: Int(seen.width.rounded()), height: Int(seen.height.rounded()),
            durationMs: Int((try await asset.load(.duration).seconds * 1000).rounded()), hasSound: !sounds.isEmpty,
            isPlain: formats.allSatisfy { CMFormatDescriptionGetMediaSubType($0) == kCMVideoCodecType_H264 }
                && heard.allSatisfy { CMFormatDescriptionGetMediaSubType($0) == kAudioFormatMPEG4AAC })
    }

    /// Evenly over the whole length, no side larger than `edge`. What cannot be read is left out.
    static func frames(of file: URL, count: Int, edge: CGFloat, durationMs: Int) async -> [CGImage] {
        let maker = AVAssetImageGenerator(asset: AVURLAsset(url: file))
        maker.appliesPreferredTrackTransform = true
        maker.maximumSize = CGSize(width: edge, height: edge)
        let slack = CMTime(value: CMTimeValue(durationMs / max(1, count * 2)), timescale: 1000)
        maker.requestedTimeToleranceBefore = slack
        maker.requestedTimeToleranceAfter = slack
        var made = [CGImage]()
        for index in 0..<count {
            let time = CMTime(value: CMTimeValue(durationMs * index / max(1, count)), timescale: 1000)
            let image: CGImage? = await withCheckedContinuation { done in
                maker.generateCGImagesAsynchronously(forTimes: [NSValue(time: time)]) { _, image, _, _, _ in done.resume(returning: image) }
            }
            if let image { made.append(image) }
        }
        return made
    }

    /// The same pictures and sound in a new file without what the camera wrote about the place.
    static func copyWithoutPlace(_ source: URL, to file: URL) async throws {
        guard let session = AVAssetExportSession(asset: AVURLAsset(url: source), presetName: AVAssetExportPresetPassthrough) else {
            throw VideoRender.Failure.unreadable
        }
        session.outputURL = file
        session.outputFileType = .mp4
        session.shouldOptimizeForNetworkUse = true
        session.metadataItemFilter = .forSharing()
        await session.export()
        if session.status != .completed {
            try? FileManager.default.removeItem(at: file)
            throw session.error ?? VideoRender.Failure.unreadable
        }
    }
}
