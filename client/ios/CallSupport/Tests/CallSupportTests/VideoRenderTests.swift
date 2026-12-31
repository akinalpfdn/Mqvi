import AVFoundation
import CoreImage
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import CallSupport

/// With real videos: what goes in is made here, and what comes out is read back.
final class VideoRenderTests: XCTestCase {
    private typealias Colour = (r: Int, g: Int, b: Int)
    private let red: Colour = (255, 0, 0), green: Colour = (0, 255, 0), blue: Colour = (0, 0, 255), white: Colour = (255, 255, 255)
    private var folder = URL(fileURLWithPath: "/")

    override func setUpWithError() throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent("video-render-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    override func tearDown() { try? FileManager.default.removeItem(at: folder) }

    private func fill(_ buffer: CVPixelBuffer, _ paint: (CGContext) -> Void) {
        CVPixelBufferLockBaseAddress(buffer, [])
        let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: CVPixelBufferGetWidth(buffer), height: CVPixelBufferGetHeight(buffer),
                                bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
        paint(context)
        CVPixelBufferUnlockBaseAddress(buffer, [])
    }

    private func set(_ context: CGContext, _ colour: Colour) {
        context.setFillColor(CGColor(srgbRed: CGFloat(colour.r) / 255, green: CGFloat(colour.g) / 255, blue: CGFloat(colour.b) / 255, alpha: 1))
    }

    /// Two seconds of 320 by 160: red, green, blue and white from the top left on, and black after the first second.
    private func source(turned: CGFloat = 0, codec: AVVideoCodecType = .h264, hdr: Bool = false) async throws -> URL {
        let file = folder.appendingPathComponent("\(UUID().uuidString).mov")
        let writer = try AVAssetWriter(outputURL: file, fileType: .mov)
        let place = AVMutableMetadataItem()
        place.identifier = .quickTimeMetadataLocationISO6709
        place.dataType = kCMMetadataDataType_QuickTimeMetadataLocation_ISO6709 as String
        place.value = "+41.0082+028.9784/" as NSString
        writer.metadata = [place]
        var settings: [String: Any] = [AVVideoCodecKey: codec, AVVideoWidthKey: 320, AVVideoHeightKey: 160]
        if hdr {
            settings[AVVideoColorPropertiesKey] = [AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_2020,
                                                   AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_2100_HLG,
                                                   AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_2020]
            settings[AVVideoCompressionPropertiesKey] = [AVVideoProfileLevelKey: "HEVC_Main10_AutoLevel"]
        }
        let video = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
        video.transform = CGAffineTransform(rotationAngle: turned)
        let into = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: hdr ? kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange : kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: 320, kCVPixelBufferHeightKey as String: 160
        ])
        writer.add(video)
        let audio = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVNumberOfChannelsKey: 1, AVSampleRateKey: 44_100, AVEncoderBitRateKey: 64_000
        ])
        writer.add(audio)
        XCTAssertTrue(writer.startWriting())
        writer.startSession(atSourceTime: .zero)
        // First: the writer holds the picture back until it has the sound beside it.
        audio.append(try silence(seconds: 2))
        audio.markAsFinished()
        let colours = CIContext()
        for index in 0..<60 {
            while !video.isReadyForMoreMediaData { try await Task.sleep(nanoseconds: 1_000_000) }
            var made: CVPixelBuffer?, drawn: CVPixelBuffer?
            CVPixelBufferPoolCreatePixelBuffer(nil, try XCTUnwrap(into.pixelBufferPool, "\(String(describing: writer.error))"), &made)
            if hdr {
                CVPixelBufferCreate(nil, 320, 160, kCVPixelFormatType_32BGRA, nil, &drawn)
                CVBufferSetAttachment(drawn!, kCVImageBufferCGColorSpaceKey, CGColorSpace(name: CGColorSpace.sRGB)!, .shouldPropagate)
            } else { drawn = made }
            fill(drawn!) { context in
                let corners: [(Colour, CGRect)] = [(red, CGRect(x: 0, y: 80, width: 160, height: 80)), (green, CGRect(x: 160, y: 80, width: 160, height: 80)),
                                                   (blue, CGRect(x: 0, y: 0, width: 160, height: 80)), (white, CGRect(x: 160, y: 0, width: 160, height: 80))]
                for (colour, part) in corners {
                    set(context, index < 30 ? colour : (0, 0, 0))
                    context.fill(part)
                }
            }
            if hdr {
                colours.render(CIImage(cvPixelBuffer: drawn!), to: made!, bounds: CGRect(x: 0, y: 0, width: 320, height: 160),
                               colorSpace: CGColorSpace(name: CGColorSpace.itur_2100_HLG))
            }
            into.append(made!, withPresentationTime: CMTime(value: CMTimeValue(index), timescale: 30))
        }
        video.markAsFinished()
        await writer.finishWriting()
        XCTAssertEqual(writer.status, .completed, "\(String(describing: writer.error))")
        return file
    }

    private func silence(seconds: Int) throws -> CMSampleBuffer {
        let count = 44_100 * seconds
        var layout = AudioStreamBasicDescription(mSampleRate: 44_100, mFormatID: kAudioFormatLinearPCM, mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
                                                 mBytesPerPacket: 2, mFramesPerPacket: 1, mBytesPerFrame: 2, mChannelsPerFrame: 1, mBitsPerChannel: 16, mReserved: 0)
        var format: CMAudioFormatDescription?, block: CMBlockBuffer?, sample: CMSampleBuffer?
        CMAudioFormatDescriptionCreate(allocator: nil, asbd: &layout, layoutSize: 0, layout: nil, magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &format)
        CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: count * 2, blockAllocator: nil, customBlockSource: nil, offsetToData: 0, dataLength: count * 2,
                                           flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block)
        CMBlockBufferFillDataBytes(with: 0, blockBuffer: block!, offsetIntoDestination: 0, dataLength: count * 2)
        CMAudioSampleBufferCreateReadyWithPacketDescriptions(allocator: nil, dataBuffer: block!, formatDescription: format!, sampleCount: count, presentationTimeStamp: .zero,
                                                             packetDescriptions: nil, sampleBufferOut: &sample)
        return sample!
    }

    private func job(_ source: URL, _ change: (inout VideoJob) -> Void = { _ in }) -> VideoJob {
        var job = VideoJob(source: source, file: folder.appendingPathComponent("\(UUID().uuidString).mp4"), startMs: 0, endMs: 2000, sound: true,
                           size: CGSize(width: 320, height: 160), matrix: .identity, output: CGSize(width: 320, height: 160),
                           videoBits: 1_000_000, audioBits: 96_000, layers: [])
        change(&job)
        return job
    }

    /// The colour at a place counted from the top left.
    private func colours(_ file: URL, at seconds: Double, _ places: [(Int, Int)]) async throws -> [Colour] {
        let maker = AVAssetImageGenerator(asset: AVURLAsset(url: file))
        maker.appliesPreferredTrackTransform = true
        maker.requestedTimeToleranceBefore = .zero
        maker.requestedTimeToleranceAfter = .zero
        let image = try maker.copyCGImage(at: CMTime(seconds: seconds, preferredTimescale: 600), actualTime: nil)
        var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
        let context = CGContext(data: &bytes, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
                                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        return places.map { x, y in
            let at = (y * image.width + x) * 4
            return (Int(bytes[at]), Int(bytes[at + 1]), Int(bytes[at + 2]))
        }
    }

    private func assertNear(_ got: [Colour], _ wanted: [Colour], within: Int = 60, _ message: String = "", line: UInt = #line) {
        for (index, (one, other)) in zip(got, wanted).enumerated() {
            let far = max(abs(one.r - other.r), abs(one.g - other.g), abs(one.b - other.b))
            XCTAssertLessThanOrEqual(far, within, "\(message) place \(index): \(one) instead of \(other)", line: line)
        }
    }

    private func moving() throws -> MovingPicture {
        let data = NSMutableData()
        let gif = CGImageDestinationCreateWithData(data, UTType.gif.identifier as CFString, 2, nil)!
        for colour in [(0, 255, 255), (255, 0, 255)] as [Colour] {
            let context = CGContext(data: nil, width: 20, height: 20, bitsPerComponent: 8, bytesPerRow: 80, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            set(context, colour)
            context.fill(CGRect(x: 0, y: 0, width: 20, height: 20))
            CGImageDestinationAddImage(gif, context.makeImage()!, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFUnclampedDelayTime: 0.2]] as CFDictionary)
        }
        CGImageDestinationFinalize(gif)
        return try XCTUnwrap(MovingPicture(data: data as Data))
    }

    private func footprint() -> Int {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        return result == KERN_SUCCESS ? Int(info.phys_footprint) : 0
    }

    func testShouldNotKeepTheFramesOfALongStickerOpen() throws {
        let count = 100, data = NSMutableData()
        let gif = CGImageDestinationCreateWithData(data, UTType.gif.identifier as CFString, count, nil)!
        let context = CGContext(data: nil, width: 512, height: 512, bitsPerComponent: 8, bytesPerRow: 2048, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        for index in 0..<count {
            // Noise: plain pictures would be packed in memory and hide what is held.
            arc4random_buf(context.data!, 2048 * 512)
            CGImageDestinationAddImage(gif, context.makeImage()!, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFUnclampedDelayTime: 0.05]] as CFDictionary)
        }
        CGImageDestinationFinalize(gif)
        let picture = try XCTUnwrap(MovingPicture(data: data as Data))
        XCTAssertEqual(picture.ends.count, count)
        let drawer = CIContext()
        let before = footprint()
        for index in 0..<count {
            autoreleasepool { _ = drawer.createCGImage(picture.frame(at: (Double(index) + 0.5) * 0.05), from: CGRect(x: 0, y: 0, width: 512, height: 512)) }
        }
        // All of them open are 100 MB.
        let grown = footprint() - before
        XCTAssertLessThan(grown, 60_000_000)
    }

    func testShouldKeepThePartThatWasChosenInAFormatEveryoneCanPlay() async throws {
        let job = job(try await source()) { $0.endMs = 1000 }
        nonisolated(unsafe) var parts = [Double]()
        try await VideoRender(job).run { parts.append($0) }
        let facts = try await VideoFacts.of(job.file)
        XCTAssertEqual(facts.width, 320)
        XCTAssertEqual(facts.durationMs, 1000, accuracy: 60)
        XCTAssertTrue(facts.hasSound && facts.isPlain)
        assertNear(try await colours(job.file, at: 0.9, [(40, 40), (280, 40), (40, 120), (280, 120)]), [red, green, blue, white])
        XCTAssertGreaterThan(parts.count, 10)
        XCTAssertEqual(parts, parts.sorted())
    }

    func testShouldStartInTheMiddleAndBeSilent() async throws {
        let job = job(try await source()) { $0.startMs = 1200; $0.sound = false }
        try await VideoRender(job).run { _ in }
        let facts = try await VideoFacts.of(job.file)
        XCTAssertEqual(facts.durationMs, 800, accuracy: 60)
        XCTAssertFalse(facts.hasSound)
        assertNear(try await colours(job.file, at: 0.1, [(40, 40)]), [(0, 0, 0)])
    }

    func testShouldTurnCutAndMakeSmallerAsThePageSays() async throws {
        // A quarter clockwise at half the size: what was at the bottom left comes to the top left.
        let job = job(try await source()) {
            $0.matrix = CGAffineTransform(a: 0, b: 0.5, c: -0.5, d: 0, tx: 80, ty: 0)
            $0.output = CGSize(width: 80, height: 160)
        }
        try await VideoRender(job).run { _ in }
        assertNear(try await colours(job.file, at: 0.5, [(15, 30), (65, 30), (15, 130), (65, 130)]), [blue, red, white, green])
        // The lower right quarter alone, up to its edges.
        let part = self.job(job.source) {
            $0.matrix = CGAffineTransform(translationX: -160, y: -80)
            $0.output = CGSize(width: 160, height: 80)
        }
        try await VideoRender(part).run { _ in }
        assertNear(try await colours(part.file, at: 0.5, [(2, 77), (157, 77), (80, 40)]), [white, white, white])
    }

    func testShouldTakeAVideoThatWasFilmedUpright() async throws {
        let job = job(try await source(turned: .pi / 2)) {
            $0.size = CGSize(width: 160, height: 320)
            $0.output = CGSize(width: 160, height: 320)
        }
        let facts = try await VideoFacts.of(job.source)
        XCTAssertEqual([facts.width, facts.height], [160, 320])
        try await VideoRender(job).run { _ in }
        assertNear(try await colours(job.file, at: 0.5, [(40, 40), (120, 40), (40, 280), (120, 280)]), [blue, red, white, green])
    }

    func testShouldPutPicturesOnItInTheirOrderAndKeepMovingOnesMoving() async throws {
        let yellow = CIImage(color: CIColor(red: 1, green: 1, blue: 0)).cropped(to: CGRect(x: 0, y: 120, width: 40, height: 40))
        let sticker = try moving()
        let job = job(try await source()) {
            $0.layers = [.still(yellow), .moving(sticker, middle: CGPoint(x: 40, y: 20), size: CGSize(width: 40, height: 20), turn: .pi / 2)]
        }
        try await VideoRender(job).run { _ in }
        // It stands on end now, over the right half of the yellow corner.
        let places = [(10, 10), (40, 6), (40, 34), (40, 60)]
        assertNear(try await colours(job.file, at: 0.1, places), [(255, 255, 0), (0, 255, 255), (0, 255, 255), red], within: 90)
        assertNear(try await colours(job.file, at: 0.3, places), [(255, 255, 0), (255, 0, 255), (255, 0, 255), red], within: 90)
        assertNear(try await colours(job.file, at: 0.5, places), [(255, 255, 0), (0, 255, 255), (0, 255, 255), red], within: 90)
    }

    func testShouldMakeOrdinaryColoursOfAnHdrVideo() async throws {
        let job = job(try await source(codec: .hevc, hdr: true))
        let before = try await VideoFacts.of(job.source)
        XCTAssertFalse(before.isPlain)
        try await VideoRender(job).run { _ in }
        let track = try await AVURLAsset(url: job.file).loadTracks(withMediaType: .video)[0]
        let format = try await track.load(.formatDescriptions)[0]
        XCTAssertEqual(CMFormatDescriptionGetMediaSubType(format), kCMVideoCodecType_H264)
        XCTAssertEqual(CMFormatDescriptionGetExtension(format, extensionKey: kCMFormatDescriptionExtension_TransferFunction) as? String,
                       kCMFormatDescriptionTransferFunction_ITU_R_709_2 as String)
        assertNear(try await colours(job.file, at: 0.5, [(40, 40), (280, 40), (40, 120)]), [red, green, blue], within: 110)
    }

    func testShouldTellNobodyWhereItWasFilmed() async throws {
        let source = try await source()
        func places(_ file: URL) async throws -> Int {
            let all = try await AVURLAsset(url: file).load(.metadata)
            return all.filter { "\($0.identifier?.rawValue ?? "")\($0.stringValue ?? "")".contains("41.0082") || $0.commonKey == .commonKeyLocation }.count
        }
        let before = try await places(source)
        XCTAssertGreaterThan(before, 0)
        let job = job(source)
        try await VideoRender(job).run { _ in }
        let copy = folder.appendingPathComponent("copy.mp4")
        try await VideoFacts.copyWithoutPlace(source, to: copy)
        let after = [try await places(job.file), try await places(copy)]
        XCTAssertEqual(after, [0, 0])
        let facts = try await VideoFacts.of(copy)
        XCTAssertEqual(facts.durationMs, 2000, accuracy: 60)
    }

    func testShouldLeaveNothingWhenItIsStoppedOrCannotBeRead() async throws {
        let job = job(try await source())
        let render = VideoRender(job)
        do {
            try await render.run { if $0 > 0.2 { render.cancel() } }
            XCTFail("went on")
        } catch { XCTAssertTrue(error is CancellationError, "\(error)") }
        XCTAssertFalse(FileManager.default.fileExists(atPath: job.file.path))
        let broken = folder.appendingPathComponent("broken.mp4")
        try Data("not a video".utf8).write(to: broken)
        do {
            try await VideoRender(self.job(broken)).run { _ in }
            XCTFail("read it")
        } catch { XCTAssertFalse(error is CancellationError) }
    }

    func testShouldShowFramesFromAllOverIt() async throws {
        let source = try await source()
        let frames = await VideoFacts.frames(of: source, count: 6, edge: 64, durationMs: 2000)
        XCTAssertEqual(frames.map(\.width), Array(repeating: 64, count: 6))
    }
}
