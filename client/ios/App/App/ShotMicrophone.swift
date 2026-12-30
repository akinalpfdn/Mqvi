@preconcurrency import AVFoundation

/// The sound of a recording, in a capture session of its own: put into the camera's, the picture would stand still while the
/// recording starts. The app's audio session is configured for it and handed back, and never while a call has it.
final class ShotMicrophone: @unchecked Sendable {
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "net.mqvi.shot.microphone")
    /// Runs on `queue`.
    private var isOn = false

    var clock: CMClock {
        if #available(iOS 15.4, *) { return session.synchronizationClock ?? CMClockGetHostTimeClock() }
        return session.masterClock ?? CMClockGetHostTimeClock()
    }

    /// False when there is no sound to be had; the video goes without.
    func start(_ recorder: ShotRecorder) async -> Bool {
        await withCheckedContinuation { done in
            queue.async { [self] in
                do {
                    let audio = AVAudioSession.sharedInstance()
                    try audio.setCategory(.playAndRecord, mode: .videoRecording, options: [.defaultToSpeaker, .allowBluetoothA2DP])
                    try audio.setActive(true)
                    isOn = true
                    // Else it configures the app's audio session itself, whenever it likes.
                    session.automaticallyConfiguresApplicationAudioSession = false
                    if session.inputs.isEmpty {
                        guard let microphone = AVCaptureDevice.default(for: .audio) else { throw CocoaError(.featureUnsupported) }
                        let input = try AVCaptureDeviceInput(device: microphone)
                        let output = AVCaptureAudioDataOutput()
                        guard session.canAddInput(input), session.canAddOutput(output) else { throw CocoaError(.featureUnsupported) }
                        session.addInput(input)
                        session.addOutput(output)
                        output.setSampleBufferDelegate(recorder, queue: recorder.queue)
                    }
                    session.startRunning()
                    done.resume(returning: session.isRunning)
                } catch {
                    print("[shot] no sound: \(error.localizedDescription)")
                    done.resume(returning: false)
                }
            }
        }
    }

    /// `inCall`: a call has the audio session now, so it is left as it is.
    func stop(inCall: Bool) {
        queue.async { [self] in
            guard isOn else { return }
            isOn = false
            session.stopRunning()
            guard !inCall else { return }
            do {
                try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
                try VoiceAudioConfiguration.configure(AVAudioSession.sharedInstance())
            } catch {
                print("[shot] audio session not handed back: \(error.localizedDescription)")
            }
        }
    }
}
