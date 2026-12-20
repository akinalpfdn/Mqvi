import Foundation
import Capacitor
import CryptoKit
import AVFoundation
import UIKit

/// JS bridge for VoIP/CallKit. CallManager (started in AppDelegate) owns PushKit +
/// CallKit; this plugin forwards its events to JS and exposes the VoIP token + a way
/// to dismiss the CallKit UI from the app.
///
/// Events use retainUntilConsumed so a cold-launch token/answer that fires before the
/// JS listener attaches is still delivered.
@objc(P2PCallPlugin)
public class P2PCallPlugin: CAPPlugin, CAPBridgedPlugin, CallManagerListener {
    public let identifier = "P2PCallPlugin"
    public let jsName = "P2PCall"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "takeRedial", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "microphoneAccess", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openMicrophoneSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeMediaReports", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "groupNames", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "bindRing", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getVoipToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "endCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setMuted", returnType: CAPPluginReturnPromise)
    ]

    public override func load() {
        CallManager.shared.listener = self
    }

    // Use the same permission as a locked-screen PushKit answer without starting capture.
    @objc func microphoneAccess(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let session = AVAudioSession.sharedInstance()
            switch session.recordPermission {
            case .granted: call.resolve(["status": "granted"])
            case .denied: call.resolve(["status": "denied"])
            case .undetermined:
                guard call.getBool("request") == true, UIApplication.shared.applicationState == .active else {
                    return call.resolve(["status": "prompt"])
                }
                session.requestRecordPermission { granted in
                    call.resolve(["status": granted ? "granted" : "denied"])
                }
            @unknown default: call.reject("Unknown microphone permission")
            }
        }
    }

    @objc func openMicrophoneSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openSettingsURLString),
                  UIApplication.shared.applicationState == .active else { return call.reject("Settings unavailable") }
            UIApplication.shared.open(url) { opened in
                if opened { call.resolve() } else { call.reject("Settings unavailable") }
            }
        }
    }

    static func accountScope(_ account: String) -> String {
        Data(SHA256.hash(data: Data(account.utf8))).base64EncodedString()
    }

    func onRedial() {
        notifyListeners("redial", data: [:])
    }

    @objc func takeRedial(_ call: CAPPluginCall) {
        guard let account = call.getString("account"), !account.isEmpty, let server = call.getString("server") else {
            return call.reject("Missing redial context")
        }
        DispatchQueue.main.async {
            guard UIApplication.shared.applicationState == .active else { return call.resolve([:]) }
            switch CallRecents.shared.take(server: server, scope: Self.accountScope(account),
                                           now: ProcessInfo.processInfo.systemUptime) {
            case nil: call.resolve([:])
            case .unavailable: call.resolve(["status": "unavailable"])
            case .dial(let peer, let video):
                guard AVAudioSession.sharedInstance().recordPermission == .granted else {
                    return call.resolve(["status": "microphone"])
                }
                call.resolve(["status": "ready", "peer": peer, "video": video])
            }
        }
    }

    /// Empty options are an explicit sign-out. A malformed update must not revoke a live call.
    @objc func groupNames(_ call: CAPPluginCall) {
        Task { @MainActor in
            if let binding = CallTransport.binding, binding.server == call.getString("server"),
               let account = call.getString("account"), binding.accountScope == Self.accountScope(account),
               let names = call.getObject("names") as? [String: String] {
                UserDefaults.standard.set(names, forKey: "mqvi.voip.groups")
            }
            call.resolve()
        }
    }

    @objc func bindRing(_ call: CAPPluginCall) {
        let server = call.getString("server")
        let registration = call.getString("registration")
        let account = call.getString("account")
        let scope = account.map(Self.accountScope)
        let binding = RingBinding(server: server ?? "", registration: registration ?? "", accountScope: scope)
        guard binding != nil || (server == nil && registration == nil && account == nil) else {
            return call.reject("Invalid VoIP registration")
        }
        Task { @MainActor in
            let reset = binding?.replaces(CallTransport.binding) ?? true
            if reset {
                UserDefaults.standard.removeObject(forKey: "mqvi.voip.groups")
                PendingMediaReports().clear()
                CallRecents.shared.clear()
            }
            CallTransport.binding = binding
            if reset { await NativeVoicePlugin.shared.endDirectSession() }
            call.resolve()
        }
    }

    @objc func takeMediaReports(_ call: CAPPluginCall) {
        guard let account = call.getString("account"), let server = call.getString("server") else {
            return call.resolve(["reports": []])
        }
        let scope = Self.accountScope(account)
        DispatchQueue.main.async {
            let rows = PendingMediaReports().take(binding: CallTransport.binding, server: server, scope: scope)
            call.resolve(["reports": rows])
        }
    }

    func onMediaReportsReady(_ data: [String: Any]) {
        notifyListeners("mediaReportsReady", data: data)
    }

    @objc func getVoipToken(_ call: CAPPluginCall) {
        // CallManager's state is main-queue only; plugin calls arrive on the bridge queue.
        DispatchQueue.main.async {
            call.resolve(["token": CallManager.shared.currentVoipToken() ?? ""])
        }
    }

    /// Dismiss the CallKit call when the call ends/declines in the app.
    @objc func endCall(_ call: CAPPluginCall) {
        guard let callId = call.getString("call_id") else {
            call.reject("call_id is required")
            return
        }
        let reason = call.getString("reason") ?? "remoteEnded"
        DispatchQueue.main.async {
            // A native answer can look like another instance until the page adopts it.
            if CallManager.shared.awaitingPage != callId {
                CallManager.shared.endCall(callId: callId, reason: reason)
            }
            call.resolve()
        }
    }

    /// Mirror an in-app mute onto the system call screen.
    @objc func setMuted(_ call: CAPPluginCall) {
        guard let callId = call.getString("call_id") else {
            call.reject("call_id is required")
            return
        }
        let muted = call.getBool("muted") ?? false
        DispatchQueue.main.async {
            CallManager.shared.setMuted(callId: callId, muted: muted)
            call.resolve()
        }
    }

    // MARK: - CallManagerListener

    func onVoipToken(_ token: String) {
        notifyListeners("voipToken", data: ["token": token], retainUntilConsumed: true)
    }

    func onCallAnswered(callId: String) {
        notifyListeners("callAnswered", data: ["call_id": callId], retainUntilConsumed: true)
    }

    func onCallEnded(callId: String) {
        notifyListeners("callEnded", data: ["call_id": callId], retainUntilConsumed: true)
    }

    func onCallMuted(callId: String, muted: Bool) {
        notifyListeners("callMuted", data: ["call_id": callId, "muted": muted], retainUntilConsumed: true)
    }

    func onCallReported(callId: String) {
        notifyListeners("callReported", data: ["call_id": callId], retainUntilConsumed: true)
    }
}
