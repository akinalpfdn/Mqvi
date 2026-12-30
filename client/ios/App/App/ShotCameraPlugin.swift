import AVFoundation
import Capacitor
import UIKit
import WebKit

/// The page's side of the photo screen's camera (client/src/native/shotCamera.ts), translated and nothing more. Files go to
/// the page by their path. The iOS half of shot/ShotCameraPlugin.kt: same name, methods, shapes and codes.
@objc(ShotCameraPlugin)
public class ShotCameraPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ShotCameraPlugin"
    public let jsName = "ShotCamera"
    public let pluginMethods: [CAPPluginMethod] = [
        "open", "close", "place", "turn", "take", "sound", "record", "stop", "setFlash", "setZoom", "focus", "discard", "toJpeg", "openSettings"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    @MainActor private lazy var device: ShotCaptureDevice = {
        let device = ShotCaptureDevice()
        device.events = self
        device.inCall = { NativeVoicePlugin.shared.hasCall }
        return device
    }()
    @MainActor private lazy var camera = ShotCamera(device: device, call: NativeVoicePlugin.shared.photoScreenCall, listener: self)
    @MainActor private var isShown = false
    /// The system's question is on the screen.
    @MainActor private var isAsking = false
    private var observers = [NSObjectProtocol]()
    private let copies = PickedCopies(caches: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0])

    public override func load() {
        // Left by an app that was killed: no page knows them any more.
        try? FileManager.default.removeItem(at: ShotCaptureDevice.folder)
        copies.sweep()
        let center = NotificationCenter.default
        observers = [
            // The page that asked for the camera is gone.
            center.addObserver(forName: .capacitorDecidePolicyForNavigationAction, object: nil, queue: .main) { [weak self] note in
                MainActor.assumeIsolated {
                    guard let self, self.isShown || self.isAsking, (note.object as? WKNavigationAction)?.targetFrame?.isMainFrame == true else { return }
                    self.dismiss()
                }
            },
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.hideFromBackground() }
            },
            center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self, self.isShown else { return }
                    Task { await self.camera.setVisible(true) }
                }
            }
        ]
    }

    deinit { observers.forEach(NotificationCenter.default.removeObserver) }

    @MainActor private func dismiss() {
        isShown = false
        Task {
            // Told to nobody: the page that would say it is gone.
            try? await camera.close()
            if !isShown { device.hide() }
        }
    }

    /// A video that runs is finished first, which takes longer than the app would be given.
    @MainActor private func hideFromBackground() {
        guard isShown else { return }
        var task = UIBackgroundTaskIdentifier.invalid
        let end: @MainActor @Sendable () -> Void = {
            if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
            task = .invalid
        }
        task = UIApplication.shared.beginBackgroundTask(expirationHandler: end)
        Task {
            await camera.setVisible(false)
            end()
        }
    }

    private struct Refused: Error {}

    /// { front, flash, box }. The page begins anew with every screen, so it says all it shows. Rejects with blocked (iOS
    /// asks once, then only the settings help) or failed.
    @objc func open(_ call: CAPPluginCall) {
        guard let box = CGRect(box: call) else { return call.reject("box is required") }
        Task { @MainActor in
            guard let webView = self.bridge?.webView else { return call.reject("No page", "failed") }
            do {
                try await self.camera.open(front: call.getBool("front") ?? false, visible: UIApplication.shared.applicationState != .background, admit: {
                    self.isAsking = true
                    defer { self.isAsking = false }
                    guard await AVCaptureDevice.requestAccess(for: .video) else { throw Refused() }
                }, show: {
                    self.isShown = true
                    self.device.flash = call.getString("flash").flatMap(ShotFlash.init) ?? .off
                    self.device.show(under: webView, box: box)
                })
                call.resolve()
            } catch is Refused {
                call.reject("Camera permission denied", "blocked")
            } catch {
                call.reject("Camera unavailable: \(error.localizedDescription)", "failed")
            }
        }
    }

    /// { callCamera: false } when the call did not get its camera back.
    @objc func close(_ call: CAPPluginCall) {
        Task { @MainActor in
            self.isShown = false
            var isBack = true
            do { try await self.camera.close() } catch { isBack = false }
            // Opened again meanwhile, the picture stays.
            if !self.isShown { self.device.hide() }
            call.resolve(["callCamera": isBack])
        }
    }

    @objc func place(_ call: CAPPluginCall) {
        guard let box = CGRect(box: call) else { return call.reject("box is required") }
        Task { @MainActor in
            self.device.place(box)
            call.resolve()
        }
    }

    @objc func turn(_ call: CAPPluginCall) {
        Task { @MainActor in
            await self.answer(call) { try await self.camera.turn(front: call.getBool("front") ?? false) }
        }
    }

    @objc func take(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                call.resolve(Self.json(try await self.camera.take()))
            } catch {
                call.reject("No photo: \(error.localizedDescription)", Self.isFull ? "storage" : "failed")
            }
        }
    }

    /// `asked` when the system's question was on the screen, over the finger on the button.
    @objc func sound(_ call: CAPPluginCall) {
        let session = AVAudioSession.sharedInstance()
        switch session.recordPermission {
        case .granted: call.resolve(["state": "granted", "asked": false])
        case .undetermined:
            session.requestRecordPermission { call.resolve(["state": $0 ? "granted" : "blocked", "asked": true]) }
        default: call.resolve(["state": "blocked", "asked": false])
        }
    }

    /// { maxBytes }. The end comes as shotRecorded. Rejects with busy while a call has the microphone.
    @objc func record(_ call: CAPPluginCall) {
        guard let maxBytes = call.getDouble("maxBytes") else { return call.reject("maxBytes is required") }
        Task { @MainActor in
            guard !NativeVoicePlugin.shared.hasCall else { return call.reject("A call has the microphone", "busy") }
            let sound = AVAudioSession.sharedInstance().recordPermission == .granted
            await self.answer(call) { try await self.camera.startRecording(sound: sound, maxBytes: Int64(maxBytes)) }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        Task { @MainActor in
            self.camera.stopRecording()
            call.resolve()
        }
    }

    /// { mode: "off" | "auto" | "on" }
    @objc func setFlash(_ call: CAPPluginCall) {
        guard let mode = call.getString("mode").flatMap(ShotFlash.init) else { return call.reject("mode is required") }
        Task { @MainActor in
            self.device.flash = mode
            call.resolve()
        }
    }

    @objc func setZoom(_ call: CAPPluginCall) {
        guard let ratio = call.getDouble("ratio") else { return call.reject("ratio is required") }
        Task { @MainActor in
            self.device.zoom(ratio)
            call.resolve()
        }
    }

    /// { x, y } in the page's CSS px.
    @objc func focus(_ call: CAPPluginCall) {
        guard let x = call.getDouble("x"), let y = call.getDouble("y") else { return call.reject("x and y are required") }
        Task { @MainActor in
            self.device.focus(CGPoint(x: x, y: y))
            call.resolve()
        }
    }

    /// The page has read a file, or does not want it.
    @objc func discard(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else { return call.reject("path is required") }
        // Only its own, and the file picker's.
        if copies.discard(path) { return call.resolve() }
        let file = URL(fileURLWithPath: path).standardizedFileURL
        if file.deletingLastPathComponent().path == ShotCaptureDevice.folder.standardizedFileURL.path {
            try? FileManager.default.removeItem(at: file)
        }
        call.resolve()
    }

    /// { path, maxPixels }: a picture as a JPEG in a file of ours, no larger. { path, size, mimeType }
    @objc func toJpeg(_ call: CAPPluginCall) {
        guard let path = call.getString("path"), let maxPixels = call.getInt("maxPixels"),
              let source = path.hasPrefix("file:") ? URL(string: path) : URL(fileURLWithPath: path) else { return call.reject("path and maxPixels are required") }
        Task.detached(priority: .userInitiated) {
            do {
                let file = try PictureJpeg.write(source, into: ShotCaptureDevice.folder, maxPixels: maxPixels)
                let size = try FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int ?? 0
                call.resolve(["path": file.path, "size": size, "mimeType": "image/jpeg"])
            } catch {
                call.reject("No JPEG: \(error.localizedDescription)", "failed")
            }
        }
    }

    @objc func openSettings(_ call: CAPPluginCall) {
        Task { @MainActor in
            if let url = URL(string: UIApplication.openSettingsURLString) { await UIApplication.shared.open(url) }
            call.resolve()
        }
    }

    @MainActor private func answer(_ call: CAPPluginCall, _ work: () async throws -> Void) async {
        do {
            try await work()
            call.resolve()
        } catch {
            call.reject("Camera unavailable: \(error.localizedDescription)", "failed")
        }
    }

    private static var isFull: Bool {
        let values = try? FileManager.default.temporaryDirectory.resourceValues(forKeys: [.volumeAvailableCapacityKey])
        return (values?.volumeAvailableCapacity ?? .max) < 10_000_000
    }

    private static func json(_ shot: Shot) -> [String: Any] {
        let size = (try? FileManager.default.attributesOfItem(atPath: shot.file.path)[.size] as? Int) ?? 0
        var json: [String: Any] = ["path": shot.file.path, "size": size, "width": shot.width, "height": shot.height,
                                   "mimeType": shot.durationMs == nil ? "image/jpeg" : "video/mp4"]
        if let length = shot.durationMs { json["durationMs"] = length }
        return json
    }
}

extension ShotCameraPlugin: ShotCameraListener {
    func onReady(_ lens: Lens) {
        notifyListeners("shotState", data: ["state": "ready", "front": lens.front, "canTurn": lens.canTurn, "hasFlash": lens.hasFlash,
                                            "minZoom": lens.minZoom, "maxZoom": lens.maxZoom])
        // Beside another app on an iPad it can be open and have nothing to show.
        if device.isBlocked { onBlocked(true) }
    }

    func onFailed() { notifyListeners("shotState", data: ["state": "failed"]) }

    func onRecorded(_ shot: Shot?, _ ending: Ending) {
        var data: [String: Any] = ["ending": ending.rawValue]
        if let shot { data["shot"] = Self.json(shot) }
        notifyListeners("shotRecorded", data: data)
    }
}

extension ShotCameraPlugin: ShotCaptureEvents {
    func onTilt(_ degrees: Int) { notifyListeners("shotTilt", data: ["degrees": degrees]) }
    func onRecording(_ elapsedMs: Int) { notifyListeners("shotTime", data: ["ms": elapsedMs]) }
    func onBlocked(_ blocked: Bool) { notifyListeners("shotState", data: ["state": blocked ? "blocked" : "free"]) }
}
