@preconcurrency import AVFoundation

/// Writes a video of the photo screen: H.264 and AAC in an MP4, which every client plays.
///
/// Its own writer, not AVCaptureMovieFileOutput: that one ends the recording when the camera is changed under it. All of it
/// happens on `queue`, where the frames and the sound arrive.
final class ShotRecorder: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
    struct Job {
        let file: URL
        /// How the phone was held at the start, in degrees clockwise. The frames always come as if it were upright.
        let tilt: Int
        let sound: Bool
        let maxBytes: Int64
        /// The sound has a clock of its own.
        let videoClock: CMClock
        let audioClock: CMClock
        let onTime: (Int) -> Void
        let ended: (Shot?, Ending) -> Void
    }

    /// 1080p that still looks sharp: a hundred seconds in 100 MB.
    private static let videoBits = 8_000_000
    /// What is written behind the size the disk tells, and the index at the end.
    private static let reserve: Int64 = 2_000_000
    private static let freeBytes: Int64 = 50_000_000
    private static let checkEvery = 0.4

    let queue = DispatchQueue(label: "net.mqvi.shot.samples", qos: .userInitiated)
    private var job: Job?
    private var writer: AVAssetWriter?
    private var video: AVAssetWriterInput?
    private var audio: AVAssetWriterInput?
    private var size = CMVideoDimensions(width: 0, height: 0)
    private var first = CMTime.invalid
    private var last = CMTime.invalid
    private var checked = CMTime.zero

    func start(_ job: Job) {
        queue.async { [self] in
            self.job = job
            first = .invalid
            last = .invalid
            checked = .zero
        }
    }

    func stop(_ ending: Ending) {
        queue.async { [self] in finish(ending) }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let job else { return }
        if output is AVCaptureAudioDataOutput { return hear(sample, job) }
        do {
            if writer == nil { try begin(sample, job) }
        } catch {
            print("[shot] the recording could not start: \(error.localizedDescription)")
            return finish(.failed)
        }
        let time = CMSampleBufferGetPresentationTimeStamp(sample)
        guard let writer, let video, !last.isValid || time > last else { return }
        guard writer.status == .writing else { return finish(.interrupted) }
        guard video.isReadyForMoreMediaData, video.append(sample) else { return }
        last = time
        let elapsed = CMTimeSubtract(time, first)
        if CMTimeSubtract(elapsed, checked).seconds >= Self.checkEvery {
            checked = elapsed
            job.onTime(Int(elapsed.seconds * 1000))
            check(job)
        }
    }

    private func begin(_ sample: CMSampleBuffer, _ job: Job) throws {
        guard let format = CMSampleBufferGetFormatDescription(sample) else { throw CocoaError(.fileWriteUnknown) }
        size = CMVideoFormatDescriptionGetDimensions(format)
        let writer = try AVAssetWriter(outputURL: job.file, fileType: .mp4)
        writer.shouldOptimizeForNetworkUse = true
        let video = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: Int(size.width),
            AVVideoHeightKey: Int(size.height),
            // The other camera can be a smaller one.
            AVVideoScalingModeKey: AVVideoScalingModeResizeAspectFill,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: Self.videoBits,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel
            ]
        ])
        video.expectsMediaDataInRealTime = true
        video.transform = CGAffineTransform(rotationAngle: CGFloat(job.tilt) * .pi / 180)
        writer.add(video)
        if job.sound {
            let audio = AVAssetWriterInput(mediaType: .audio, outputSettings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC, AVNumberOfChannelsKey: 1, AVSampleRateKey: 44_100, AVEncoderBitRateKey: 96_000
            ])
            audio.expectsMediaDataInRealTime = true
            writer.add(audio)
            self.audio = audio
        }
        guard writer.startWriting() else { throw writer.error ?? CocoaError(.fileWriteUnknown) }
        first = CMSampleBufferGetPresentationTimeStamp(sample)
        writer.startSession(atSourceTime: first)
        self.writer = writer
        self.video = video
    }

    private func hear(_ sample: CMSampleBuffer, _ job: Job) {
        guard let audio, writer?.status == .writing, first.isValid, audio.isReadyForMoreMediaData else { return }
        let own = CMSampleBufferGetPresentationTimeStamp(sample)
        let time = CMSyncConvertTime(own, from: job.audioClock, to: job.videoClock)
        guard time >= first else { return }
        let timing = CMSampleTimingInfo(duration: CMSampleBufferGetDuration(sample), presentationTimeStamp: time, decodeTimeStamp: .invalid)
        // One timing for the buffer: its samples follow one another at the rate the format names.
        var perSample = timing
        perSample.duration = CMTime(value: 1, timescale: CMTimeScale(rate(of: sample)))
        guard let moved = try? CMSampleBuffer(copying: sample, withNewTiming: [perSample]) else { return }
        audio.append(moved)
    }

    private func rate(of sample: CMSampleBuffer) -> Double {
        CMSampleBufferGetFormatDescription(sample).flatMap(CMAudioFormatDescriptionGetStreamBasicDescription)?.pointee.mSampleRate ?? 44_100
    }

    private func check(_ job: Job) {
        let written = (try? FileManager.default.attributesOfItem(atPath: job.file.path)[.size] as? Int64) ?? 0
        if written >= job.maxBytes - max(Self.reserve, job.maxBytes / 20) { return finish(.size) }
        let room = try? job.file.deletingLastPathComponent()
            .resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity
        if let room, Int64(room) < Self.freeBytes { finish(.storage) }
    }

    private func finish(_ ending: Ending) {
        guard let job else { return }
        self.job = nil
        let writer = writer, length = last.isValid ? CMTimeSubtract(last, first) : .zero
        let lies = job.tilt % 180 != 0
        let shot = Shot(file: job.file, width: Int(lies ? size.height : size.width), height: Int(lies ? size.width : size.height),
                        durationMs: Int(length.seconds * 1000))
        self.writer = nil
        let inputs = [video, audio]
        video = nil
        audio = nil
        guard let writer, writer.status == .writing, length > .zero else {
            writer?.cancelWriting()
            try? FileManager.default.removeItem(at: job.file)
            return job.ended(nil, .failed)
        }
        inputs.forEach { $0?.markAsFinished() }
        writer.finishWriting {
            if writer.status == .completed { return job.ended(shot, ending) }
            try? FileManager.default.removeItem(at: job.file)
            job.ended(nil, .failed)
        }
    }
}
