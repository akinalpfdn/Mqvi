import Foundation
import Capacitor
import CryptoKit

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
        CAPPluginMethod(name: "takeMediaReports", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "bindRing", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getVoipToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "endCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setMuted", returnType: CAPPluginReturnPromise)
    ]

    public override func load() {
        CallManager.shared.listener = self
    }

    /// Empty options are an explicit sign-out. A malformed update must not revoke a live call.
    @objc func bindRing(_ call: CAPPluginCall) {
        let server = call.getString("server")
        let registration = call.getString("registration")
        let account = call.getString("account")
        let scope = account.map { Data(SHA256.hash(data: Data($0.utf8))).base64EncodedString() }
        let binding = RingBinding(server: server ?? "", registration: registration ?? "", accountScope: scope)
        guard binding != nil || (server == nil && registration == nil && account == nil) else {
            return call.reject("Invalid VoIP registration")
        }
        Task { @MainActor in
            let reset = binding?.replaces(CallTransport.binding) ?? true
            if reset { PendingMediaReports().clear() }
            CallTransport.binding = binding
            if reset { await NativeVoicePlugin.shared.endDirectSession() }
            call.resolve()
        }
    }

    @objc func takeMediaReports(_ call: CAPPluginCall) {
        guard let account = call.getString("account"), let server = call.getString("server") else {
            return call.resolve(["reports": []])
        }
        let scope = Data(SHA256.hash(data: Data(account.utf8))).base64EncodedString()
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
