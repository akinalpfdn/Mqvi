@preconcurrency import AVFoundation
import CoreMotion
import UIKit

enum ShotFlash: String { case off, auto, on }

@MainActor
protocol ShotCaptureEvents: AnyObject {
    /// How the phone is held, in degrees clockwise from upright. An iPhone's page stays upright and turns its icons.
    func onTilt(_ degrees: Int)
    func onRecording(_ elapsedMs: Int)
    /// Another app or the system has the camera (true), or it is back (false).
    func onBlocked(_ blocked: Bool)
    /// It stopped and does not run again. Asking once more is up to the user.
    func onFailed()
}

/// The phone's camera, its picture under the page: the page is see-through while the photo screen is open and draws the
/// controls over it. The Android half is shot/CameraXDevice.kt.
///
/// What the picture shows is what is shot: all of it is 16:9, as the page's box.
@MainActor
final class ShotCaptureDevice: NSObject, ShotCameraDevice {
    /// Its session is touched on `work` only.
    final class Capture: @unchecked Sendable {
        let session = AVCaptureSession()
        let photo = AVCapturePhotoOutput()
        let frames = AVCaptureVideoDataOutput()
        var input: AVCaptureDeviceInput?
        var front = false
        /// The zoom factor that looks like 1×: with an ultra-wide lens the device counts from that one.
        var base: CGFloat = 1
        var observers = [NSObjectProtocol]()
        /// Each vain start is answered with another error.
        var isLost = false
    }

    struct Unavailable: Error {}

    private static let maxZoom: CGFloat = 10
    nonisolated static let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("shots")

    weak var events: ShotCaptureEvents?
    /// Whether a call has the audio session.
    var inCall: () -> Bool = { false }
    private(set) var isBlocked = false
    var flash = ShotFlash.off { didSet { applyTorch() } }

    private let work = DispatchQueue(label: "net.mqvi.shot.session", qos: .userInitiated)
    private let recorder = ShotRecorder()
    private lazy var microphone = ShotMicrophone(inCall: { [weak self] in self?.inCall() ?? false })
    private let motion = CMMotionManager()
    private var tilt = 0
    private var current: Capture?
    private var isRecording = false
    private var photos = [Int64: PhotoTaker]()

    private weak var webView: UIView?
    private var backdrop: UIView?
    private let picture = AVCaptureVideoPreviewLayer()
    private var wasIdleOff = false
    /// How the web view looked before.
    private var solid: (isOpaque: Bool, color: UIColor?, scroll: UIColor?)?

    // MARK: The picture under the page

    func show(under webView: UIView, box: CGRect) {
        if backdrop == nil, let parent = webView.superview {
            let under = UIView(frame: parent.bounds)
            under.backgroundColor = .black
            under.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            under.isUserInteractionEnabled = false
            picture.videoGravity = .resizeAspectFill
            under.layer.addSublayer(picture)
            parent.insertSubview(under, belowSubview: webView)
            backdrop = under
            self.webView = webView
            setSeeThrough(true)
            wasIdleOff = UIApplication.shared.isIdleTimerDisabled
            UIApplication.shared.isIdleTimerDisabled = true
            followTilt()
        }
        // Only changes are told, and a new page begins upright.
        events?.onTilt(tilt)
        place(box)
    }

    func place(_ box: CGRect) {
        let origin = webView?.frame.origin ?? .zero
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        picture.frame = box.offsetBy(dx: origin.x, dy: origin.y)
        CATransaction.commit()
        applyInterface()
    }

    func hide() {
        guard let backdrop else { return }
        motion.stopAccelerometerUpdates()
        picture.session = nil
        picture.removeFromSuperlayer()
        backdrop.removeFromSuperview()
        self.backdrop = nil
        setSeeThrough(false)
        UIApplication.shared.isIdleTimerDisabled = wasIdleOff
    }

    private func setSeeThrough(_ on: Bool) {
        guard let webView else { return }
        let scroll = webView.subviews.compactMap { $0 as? UIScrollView }.first
        if on {
            solid = (webView.isOpaque, webView.backgroundColor, scroll?.backgroundColor)
            webView.isOpaque = false
            webView.backgroundColor = .clear
            scroll?.backgroundColor = .clear
        } else if let solid {
            webView.isOpaque = solid.isOpaque
            webView.backgroundColor = solid.color
            scroll?.backgroundColor = solid.scroll
        }
    }

    /// The accelerometer, not UIDevice: with the rotation lock on that one stays upright.
    private func followTilt() {
        guard motion.isAccelerometerAvailable else { return }
        motion.accelerometerUpdateInterval = 0.2
        motion.startAccelerometerUpdates(to: .main) { [weak self] data, _ in
            guard let force = data?.acceleration else { return }
            MainActor.assumeIsolated { self?.tilted(x: force.x, y: force.y) }
        }
    }

    private func tilted(x: Double, y: Double) {
        // Lying flat says nothing. The margin keeps it from flickering between two sides.
        guard max(abs(x), abs(y)) > 0.55, abs(abs(x) - abs(y)) > 0.2 else { return }
        let next = abs(x) > abs(y) ? (x > 0 ? 90 : 270) : (y > 0 ? 180 : 0)
        guard next != tilt else { return }
        tilt = next
        events?.onTilt(next)
    }

    /// An iPad's page turns with it, and the picture has to as well.
    private func applyInterface() {
        guard let connection = picture.connection, connection.isVideoOrientationSupported else { return }
        switch webView?.window?.windowScene?.interfaceOrientation {
        case .landscapeLeft: connection.videoOrientation = .landscapeLeft
        case .landscapeRight: connection.videoOrientation = .landscapeRight
        case .portraitUpsideDown: connection.videoOrientation = .portraitUpsideDown
        default: connection.videoOrientation = .portrait
        }
    }

    // MARK: Camera

    private func onWork<T>(_ task: @escaping () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { done in
            work.async { done.resume(with: Result(catching: task)) }
        }
    }

    func open(front: Bool) async throws -> Capture {
        guard UIApplication.shared.applicationState != .background else { throw Unavailable() }
        let capture = Capture()
        isBlocked = false
        watch(capture)
        do {
            let recorder = recorder
            try await onWork {
                capture.frames.setSampleBufferDelegate(recorder, queue: recorder.queue)
                try Self.point(capture, front: front)
                capture.session.startRunning()
                guard capture.session.isRunning || capture.session.isInterrupted else { throw Unavailable() }
            }
        } catch {
            unwatch(capture)
            throw error
        }
        current = capture
        picture.session = capture.session
        applyInterface()
        return capture
    }

    func turn(_ camera: Capture, front: Bool) async throws {
        try await onWork { try Self.point(camera, front: front) }
        applyInterface()
        if isRecording { applyTorch() }
    }

    func free(_ camera: Capture) async {
        unwatch(camera)
        if current === camera { current = nil }
        picture.session = nil
        _ = try? await onWork { camera.session.stopRunning() }
    }

    private nonisolated static func best(front: Bool) -> AVCaptureDevice? {
        // The ones that go through several lenses first: they zoom without a jump.
        let types: [AVCaptureDevice.DeviceType] = front ? [.builtInWideAngleCamera]
            : [.builtInTripleCamera, .builtInDualWideCamera, .builtInDualCamera, .builtInWideAngleCamera]
        return AVCaptureDevice.DiscoverySession(deviceTypes: types, mediaType: .video, position: front ? .front : .back).devices
            .min { types.firstIndex(of: $0.deviceType)! < types.firstIndex(of: $1.deviceType)! }
    }

    private nonisolated static func point(_ capture: Capture, front: Bool) throws {
        guard let device = best(front: front) else { throw Unavailable() }
        let session = capture.session
        let input = try AVCaptureDeviceInput(device: device)
        session.beginConfiguration()
        do {
            // Put in and taken out by itself while a recording starts and ends (ShotMicrophone).
            session.automaticallyConfiguresApplicationAudioSession = false
            if #available(iOS 16.0, *), session.isMultitaskingCameraAccessSupported { session.isMultitaskingCameraAccessEnabled = true }
            let before = capture.input
            if let before { session.removeInput(before) }
            // One that the next camera has not would keep it out.
            session.sessionPreset = .high
            guard session.canAddInput(input) else {
                if let before, session.canAddInput(before) { session.addInput(before) }
                throw Unavailable()
            }
            session.addInput(input)
            capture.input = input
            if session.outputs.isEmpty {
                guard session.canAddOutput(capture.photo), session.canAddOutput(capture.frames) else { throw Unavailable() }
                session.addOutput(capture.photo)
                session.addOutput(capture.frames)
                capture.frames.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
                capture.frames.alwaysDiscardsLateVideoFrames = false
            }
            if session.canSetSessionPreset(.hd1920x1080) { session.sessionPreset = .hd1920x1080 }
            // Always as if the phone were upright, whichever way the sensor sits in it.
            if let connection = capture.frames.connection(with: .video) {
                if connection.isVideoOrientationSupported { connection.videoOrientation = .portrait }
                mirror(connection, front)
            }
            session.commitConfiguration()
        } catch {
            session.commitConfiguration()
            throw error
        }
        capture.front = front
        // The largest the sensor gives in this shape.
        if #available(iOS 16.0, *) {
            if let largest = device.activeFormat.supportedMaxPhotoDimensions.max(by: { Int($0.width) * Int($0.height) < Int($1.width) * Int($1.height) }) {
                capture.photo.maxPhotoDimensions = largest
            }
        } else {
            capture.photo.isHighResolutionCaptureEnabled = true
        }
        let hasUltraWide = device.constituentDevices.first?.deviceType == .builtInUltraWideCamera
        capture.base = hasUltraWide ? CGFloat(device.virtualDeviceSwitchOverVideoZoomFactors.first?.doubleValue ?? 1) : 1
        try? change(device) { $0.videoZoomFactor = capture.base }
    }

    /// As the picture shows it.
    private nonisolated static func mirror(_ connection: AVCaptureConnection, _ front: Bool) {
        guard connection.isVideoMirroringSupported else { return }
        connection.automaticallyAdjustsVideoMirroring = false
        connection.isVideoMirrored = front
    }

    private nonisolated static func change(_ device: AVCaptureDevice, _ with: (AVCaptureDevice) -> Void) throws {
        try device.lockForConfiguration()
        defer { device.unlockForConfiguration() }
        with(device)
    }

    private func watch(_ capture: Capture) {
        let center = NotificationCenter.default
        func on(_ name: Notification.Name, _ then: @escaping @MainActor (Notification) -> Void) {
            capture.observers.append(center.addObserver(forName: name, object: capture.session, queue: .main) { note in
                MainActor.assumeIsolated { then(note) }
            })
        }
        on(.AVCaptureSessionWasInterrupted) { [weak self] note in
            guard let self else { return }
            // Behind the screen the camera is let go of anyway.
            let reason = (note.userInfo?[AVCaptureSessionInterruptionReasonKey] as? Int).flatMap(AVCaptureSession.InterruptionReason.init)
            if self.isRecording { self.recorder.stop(.interrupted) }
            guard reason != .videoDeviceNotAvailableInBackground else { return }
            self.isBlocked = true
            self.events?.onBlocked(true)
        }
        on(.AVCaptureSessionInterruptionEnded) { [weak self] _ in
            guard let self, self.isBlocked else { return }
            self.isBlocked = false
            self.events?.onBlocked(false)
        }
        on(.AVCaptureSessionRuntimeError) { [weak self] _ in
            guard let self, !capture.isLost else { return }
            // Media services were reset, for one.
            self.work.async {
                capture.session.startRunning()
                guard !capture.session.isRunning, !capture.session.isInterrupted else { return }
                Task { @MainActor in
                    guard self.current === capture, !capture.isLost else { return }
                    capture.isLost = true
                    self.events?.onFailed()
                }
            }
        }
    }

    private func unwatch(_ capture: Capture) {
        capture.observers.forEach(NotificationCenter.default.removeObserver)
        capture.observers = []
    }

    func lens(_ camera: Capture) -> Lens {
        guard let device = camera.input?.device else { return Lens(front: camera.front, canTurn: false, hasFlash: false, minZoom: 1, maxZoom: 1) }
        return Lens(front: camera.front,
                    canTurn: Self.best(front: true) != nil && Self.best(front: false) != nil,
                    hasFlash: camera.photo.supportedFlashModes.contains(.on) || device.hasTorch,
                    minZoom: Double(device.minAvailableVideoZoomFactor / camera.base),
                    maxZoom: Double(min(device.maxAvailableVideoZoomFactor / camera.base, Self.maxZoom)))
    }

    func zoom(_ ratio: Double) {
        guard let capture = current, let device = capture.input?.device else { return }
        let factor = min(max(CGFloat(ratio) * capture.base, device.minAvailableVideoZoomFactor), device.maxAvailableVideoZoomFactor)
        work.async { try? Self.change(device) { $0.videoZoomFactor = factor } }
    }

    /// At a point of the web view.
    func focus(_ point: CGPoint) {
        guard let device = current?.input?.device else { return }
        let origin = webView?.frame.origin ?? .zero
        let inPicture = CGPoint(x: point.x + origin.x - picture.frame.minX, y: point.y + origin.y - picture.frame.minY)
        let at = picture.captureDevicePointConverted(fromLayerPoint: inPicture)
        work.async {
            try? Self.change(device) {
                if $0.isFocusPointOfInterestSupported, $0.isFocusModeSupported(.continuousAutoFocus) {
                    $0.focusPointOfInterest = at
                    $0.focusMode = .continuousAutoFocus
                }
                if $0.isExposurePointOfInterestSupported, $0.isExposureModeSupported(.continuousAutoExposure) {
                    $0.exposurePointOfInterest = at
                    $0.exposureMode = .continuousAutoExposure
                }
            }
        }
    }

    private func applyTorch() {
        guard let device = current?.input?.device, device.hasTorch else { return }
        let mode: AVCaptureDevice.TorchMode = isRecording && flash == .on ? .on : .off
        work.async { try? Self.change(device) { if $0.isTorchModeSupported(mode) { $0.torchMode = mode } } }
    }

    // MARK: Files

    private func file(_ kind: String) throws -> URL {
        try FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
        return Self.folder.appendingPathComponent("\(UUID().uuidString).\(kind)")
    }

    func take(_ camera: Capture) async throws -> Shot {
        let file = try file("jpg"), tilt = tilt, flash = flash
        let settings = AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.jpeg])
        if #available(iOS 16.0, *) { settings.maxPhotoDimensions = camera.photo.maxPhotoDimensions } else { settings.isHighResolutionPhotoEnabled = true }
        let mode: AVCaptureDevice.FlashMode = flash == .on ? .on : flash == .auto ? .auto : .off
        if camera.photo.supportedFlashModes.contains(mode) { settings.flashMode = mode }
        let id = settings.uniqueID
        defer { photos[id] = nil }
        return try await withCheckedThrowingContinuation { done in
            let taker = PhotoTaker(file: file, done: done)
            photos[id] = taker
            work.async {
                guard let connection = camera.photo.connection(with: .video), connection.isActive else {
                    return taker.finish(.failure(Unavailable()))
                }
                if connection.isVideoOrientationSupported {
                    // The way the phone is held; the names of the two sides are swapped between device and picture.
                    connection.videoOrientation = tilt == 90 ? .landscapeLeft : tilt == 270 ? .landscapeRight : tilt == 180 ? .portraitUpsideDown : .portrait
                }
                Self.mirror(connection, camera.front)
                camera.photo.capturePhoto(with: settings, delegate: taker)
            }
        }
    }

    func record(_ camera: Capture, sound: Bool, maxBytes: Int64, ended: @escaping @MainActor (Shot?, Ending) -> Void) async throws {
        let file = try file("mp4")
        let hears = sound ? await microphone.start(recorder) : false
        guard current === camera, !isBlocked else {
            microphone.stop()
            throw Unavailable()
        }
        isRecording = true
        applyTorch()
        let clock: CMClock?
        if #available(iOS 15.4, *) { clock = camera.session.synchronizationClock } else { clock = camera.session.masterClock }
        recorder.start(.init(
            file: file, tilt: tilt, sound: hears, maxBytes: maxBytes,
            videoClock: clock ?? CMClockGetHostTimeClock(), audioClock: microphone.clock,
            onTime: { [weak self] ms in Task { @MainActor in self?.events?.onRecording(ms) } },
            ended: { [weak self] shot, ending in
                Task { @MainActor in
                    if let self {
                        self.isRecording = false
                        self.applyTorch()
                        self.microphone.stop()
                    }
                    ended(shot, ending)
                }
            }))
    }

    func stopRecording(_ camera: Capture) {
        recorder.stop(.asked)
    }

    func discard(_ shot: Shot) {
        try? FileManager.default.removeItem(at: shot.file)
    }
}

/// One photo on its way to its file.
private final class PhotoTaker: NSObject, AVCapturePhotoCaptureDelegate, @unchecked Sendable {
    private let file: URL
    private var done: CheckedContinuation<Shot, Error>?
    private let lock = NSLock()

    init(file: URL, done: CheckedContinuation<Shot, Error>) {
        self.file = file
        self.done = done
    }

    func finish(_ result: Result<Shot, Error>) {
        lock.lock()
        let waiting = done
        done = nil
        lock.unlock()
        waiting?.resume(with: result)
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
        if let error { return finish(.failure(error)) }
        guard let data = photo.fileDataRepresentation() else { return finish(.failure(CocoaError(.fileWriteUnknown))) }
        let size = photo.resolvedSettings.photoDimensions
        let raw = (photo.metadata[String(kCGImagePropertyOrientation)] as? NSNumber)?.uint32Value ?? 1
        let isTurned = raw >= 5
        do {
            try data.write(to: file)
            finish(.success(Shot(file: file, width: Int(isTurned ? size.height : size.width), height: Int(isTurned ? size.width : size.height))))
        } catch {
            finish(.failure(error))
        }
    }

    /// Also when there was no picture at all.
    func photoOutput(_ output: AVCapturePhotoOutput, didFinishCaptureFor settings: AVCaptureResolvedPhotoSettings, error: Error?) {
        finish(.failure(error ?? CocoaError(.fileWriteUnknown)))
    }
}
