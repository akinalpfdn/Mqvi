import Foundation
import Capacitor

/// API parity with Android's foreground service. iOS keeps channel voice alive in the background by
/// showing it to CallKit as a call (NativeVoicePlugin), not through this plugin.
@objc(VoiceCallPlugin)
public class VoiceCallPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VoiceCallPlugin"
    public let jsName = "VoiceCallService"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise)
    ]

    @objc func start(_ call: CAPPluginCall) {
        call.resolve()
    }

    @objc func stop(_ call: CAPPluginCall) {
        call.resolve()
    }
}
