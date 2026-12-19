import UIKit
import AVFoundation
import UserNotifications
import Capacitor
import Intents
import LiveKitWebRTC

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Category only, never setActive: a session the app activated itself left CallKit calls
        // silent. Calls and channel voice activate it through WebRTC when they need it.
        let audioSession = AVAudioSession.sharedInstance()
        do {
            try VoiceAudioConfiguration.configure(audioSession)
            // Minimize audio latency — 5ms buffer instead of the ~23ms default.
            try audioSession.setPreferredIOBufferDuration(0.005)
        } catch {
            print("Failed to configure AVAudioSession: \(error.localizedDescription)")
        }

        // Listen for audio session interruptions (phone calls, Siri, etc.)
        // and reactivate when the interruption ends to resume WebRTC audio.
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAudioInterruption),
            name: AVAudioSession.interruptionNotification,
            object: audioSession
        )

        // Register for VoIP pushes + CallKit at launch so a cold-launch incoming-call
        // push is reported to CallKit before the WebView loads.
        NativeVoicePlugin.shared.prepareCalls()
        CallManager.shared.start()

        return true
    }

    /// Reactivates the session after an interruption, only while a call or channel voice holds it:
    /// doing it unconditionally stopped other apps' audio after every Siri or phone call.
    @objc private func handleAudioInterruption(_ notification: Notification) {
        guard let info = notification.userInfo,
              let typeValue = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeValue) else { return }
        #if DEBUG
        print("[audio] interruption \(type == .began ? "began" : "ended") rtcActive=\(LKRTCAudioSession.sharedInstance().isActive)")
        #endif

        if type == .ended, LKRTCAudioSession.sharedInstance().isActive {
            do {
                try AVAudioSession.sharedInstance().setActive(true, options: .notifyOthersOnDeactivation)
            } catch {
                print("Failed to reactivate audio session after interruption: \(error)")
            }
        }
    }

    // Forward APNs registration to Capacitor so @capacitor/push-notifications emits the
    // device token to JS (its "registration" event). Without this the plugin never fires,
    // so the iOS APNs message token is never registered and DM pushes never arrive. (VoIP
    // is unaffected — PushKit is wired directly in CallManager, not via this delegate.)
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

    // dm_read retraction — the iOS counterpart of MqviMessagingService's native handling on
    // Android. The server sends a silent content-available push when a conversation is read on
    // another device; the delivered DM notification's identifier is its apns-collapse-id
    // ("dm:<channelId>", see dmNotificationTag on the server), so it can be removed directly.
    // Handled natively because the WebView may be suspended while backgrounded. Best-effort by
    // iOS design (background pushes are throttled, never delivered to a force-quit app) — the
    // reconnect sweep in pushDismiss.ts is the backstop.
    func application(_ application: UIApplication,
                     didReceiveRemoteNotification userInfo: [AnyHashable: Any],
                     fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        guard let type = userInfo["type"] as? String, type == "dm_read",
              let channelID = userInfo["dm_channel_id"] as? String, !channelID.isEmpty else {
            completionHandler(.noData)
            return
        }

        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ["dm:" + channelID])
        completionHandler(.newData)
    }
}

// UIKit creates the window and MqviViewController from the scene's Main storyboard.
// PushKit and CallKit stay in AppDelegate so they also start without a connected scene.
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        // On a cold launch the link arrives here instead of the running-scene callbacks.
        for activity in connectionOptions.userActivities {
            self.scene(scene, continue: activity)
        }
        self.scene(scene, openURLContexts: connectionOptions.urlContexts)

        // Capacitor installs its notification router when the storyboard loads the view.
        // A tap that created this scene can predate that registration.
        if let response = connectionOptions.notificationResponse,
           let controller = window?.rootViewController as? MqviViewController {
            controller.loadViewIfNeeded()
            controller.bridge?.notificationRouter.userNotificationCenter(
                .current(), didReceive: response, withCompletionHandler: {})
        }
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        for context in contexts {
            var options: [UIApplication.OpenURLOptionsKey: Any] = [.openInPlace: context.options.openInPlace]
            options[.sourceApplication] = context.options.sourceApplication
            options[.annotation] = context.options.annotation
            _ = ApplicationDelegateProxy.shared.application(.shared, open: context.url, options: options)
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        if let intent = userActivity.interaction?.intent {
            let contacts: [INPerson]?
            let video: Bool?
            switch intent {
            case let call as INStartCallIntent:
                contacts = call.contacts?.isEmpty == false ? call.contacts : call.callRecordToCallBack?.participants
                switch call.callCapability {
                case .videoCall: video = true
                case .audioCall: video = false
                default: video = nil
                }
            case let call as INStartAudioCallIntent:
                contacts = call.contacts
                video = false
            case let call as INStartVideoCallIntent:
                contacts = call.contacts
                video = true
            default:
                return forward(userActivity)
            }
            guard let contacts, contacts.count == 1, let handle = contacts.first?.personHandle?.value else { return }
            CallManager.shared.requestRedial(handle: handle, video: video)
            return
        }
        forward(userActivity)
    }

    private func forward(_ userActivity: NSUserActivity) {
        _ = ApplicationDelegateProxy.shared.application(.shared, continue: userActivity, restorationHandler: { _ in })
    }
}
