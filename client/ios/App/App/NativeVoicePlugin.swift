import Foundation
import AVFoundation
import CryptoKit
import Capacitor
import LiveKit
import UIKit

/// Native voice plugin for iOS — handles LiveKit voice connection natively
/// instead of through WKWebView, so audio continues when app is backgrounded.
///
/// In the mobile apps this replaces the JS SDK LiveKit connection for voice (Android has its own,
/// voice/VoiceEngine.kt); Electron and the web keep the JS SDK. Watched screen shares are drawn
/// natively too (NativeShareVideo), since the page's room never connects.
@objc(NativeVoicePlugin)
public class NativeVoicePlugin: CAPPlugin, CAPBridgedPlugin, RoomDelegate {
    @MainActor static let shared = NativeVoicePlugin()
    @MainActor private let direct = DirectCallCoordinator()
    @MainActor private var joinGeneration = 0

    public let identifier = "NativeVoicePlugin"
    public let jsName = "NativeVoice"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getAudioRouteState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "selectAudioRoute", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getCameraState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "changeCamera", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setHiddenCameras", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setCameraLayout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hideCameras", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setCameraEffect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openCameraPreview", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "closeCameraPreview", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setCameraPreviewLayout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "adoptableCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discardOrphanedCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setMicEnabled", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setCallPreferences", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setDeafened", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRemoteVolumes", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isConnected", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setWatchedScreenShares", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setScreenShareLayout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hideScreenShares", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getScreenShares", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getScreenShareStats", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setCallName", returnType: CAPPluginReturnPromise)
    ]

    /// utils/constants.ts SCREEN_SHARE_IDENTITY_SUFFIX: a phone's share joins as `{userId}_ss`.
    private static let screenShareSuffix = "_ss"
    /// The participant attribute the server writes while it keeps the user deafened: Go's serverDeafenedAttribute.
    private static let serverDeafenedAttribute = "mqvi.server_deafened"

    @MainActor private lazy var routes = CallAudioRoute(session: AudioRouteSession()) { [weak self] state in
        self?.notifyListeners("nativeVoiceAudioRouteChanged", data: Self.routeData(state))
    }
    @MainActor private lazy var cameras: RoomCameras = {
        let controller = RoomCameras()
        controller.onChange = { [weak self] state in
            self?.notifyListeners("nativeCameraState", data: state)
            self?.updatePicture()
        }
        controller.onPreviewFailed = { [weak self] in
            self?.notifyListeners("nativeCameraEffect", data: ["kind": "previewFailed"])
        }
        CameraEffect.shared.onEvent = { [weak self] event in
            switch event {
            case .failed:
                self?.notifyListeners("nativeCameraEffect", data: ["kind": "failed"])
                Task { await self?.cameras.turnOff() }
            case let .slow(averageMs):
                self?.notifyListeners("nativeCameraEffect", data: ["kind": "slow", "averageMs": averageMs])
            }
        }
        return controller
    }()
    /// The photo screen borrows the camera, and records sound only while nobody else has the microphone.
    @MainActor var photoScreenCall: ShotCameraCall { cameras }
    @MainActor var hasCall: Bool { room != nil || direct.owner != nil || direct.pending != nil || CallManager.shared.directId != nil }
    private var room: Room? {
        didSet {
            guard let oldValue, oldValue !== room else { return }
            MainActor.assumeIsolated { onRoomLeft?(oldValue) }
        }
    }
    /// Told whenever this plugin lets a room go, whatever the reason: a call's screen share goes with it.
    @MainActor var onRoomLeft: ((Room) -> Void)?

    /// The room this call is in now, nil while it has none.
    @MainActor func callRoom(_ callId: String) -> Room? { direct.owner?.id == callId ? room : nil }

    /// In a channel or a call, one being joined or rejoined included.
    @MainActor var isInVoice: Bool {
        room != nil || direct.occupied || CallManager.shared.channelCall != nil
    }

    @MainActor private let speech = ChannelSpeech()
    @MainActor private var channelActivity: (server: String, key: String)?

    @MainActor private func reportSpeech(_ room: Room, speaking: Bool) {
        guard speaking, let target = channelActivity, let user = Self.userId(of: room.localParticipant) else {
            speech.stop()
            return
        }
        speech.start(sample: { [weak self, weak room] in
            guard let self, let room, room === self.room else { return .stopped }
            return .init(connected: room.connectionState == .connected, speaking: room.localParticipant.isSpeaking,
                         publishing: self.mic.isPublishing, foreground: self.isInForeground)
        }, report: {
            // A short reply can end before the request completes.
            Task { await CallTransport.reportSpeech(server: target.server, user: user, key: target.key) }
        })
    }

    @MainActor private var playback = RoomPlayback()
    /// Main actor only. The server keeps this user deafened (their participant's `mqvi.server_deafened`
    /// attribute, which only the server writes). Read from the room, so it holds while the page sleeps.
    private var serverDeafened = false

    /// Main actor only. Local deafen is independent of moderator state.
    private var isDeafened = false
    /// The page's mic switch. A server mute takes the publish permission away; when it comes back the
    /// mic is turned on again from it, as the web does on ParticipantPermissionsChanged.
    @MainActor private lazy var mic = SerialMic { error in
        if !(error is CancellationError) { CallManager.record("mic.switch.failed", code: (error as NSError).code) }
        print("[NativeVoice] mic switch failed: \(error.localizedDescription)")
    }
    /// The server's moves, one at a time, the newest winning (CallSupport/VoiceMoveQueue.swift).
    @MainActor private lazy var moves = VoiceMoveQueue<VoiceMove>(
        seqOf: { $0.seq },
        follow: { [weak self] move in try await self?.followMove(move) },
        onMoved: { [weak self] move in
            self?.notifyListeners("nativeVoiceMoved", data: move.event.merging(
                ["url": move.url, "token": move.token, "e2eePassphrase": move.e2eePassphrase ?? ""]) { $1 })
        },
        onFailed: { [weak self] move, error in
            print("[NativeVoice] move to channel \(move.channelId) failed: \(error.localizedDescription)")
            self?.notifyListeners("nativeVoiceMoveFailed", data: move.event.merging(["error": error.localizedDescription]) { $1 })
        }
    )
    /// Main actor only. The current room's E2EE passphrase: the key a move's sealed target passphrase opens with.
    private var roomPassphrase: String?
    /// Main actor only. The channel's name, as CallKit shows the call (setCallName, or a move's target).
    private var callName = "mqvi"
    /// The rejection code of a connect another connect or a move replaced (nativePlugins.ts).
    private static let replacedCode = "replaced"
    /// Main actor only. This user's key for authenticating moves (hex), from the page's connect.
    private var moveKey: String?
    /// Main actor only. Gives the engine back to the SDK if CallKit never activates the session.
    private var callKitFallback: Task<Void, Never>?
    /// Main actor only. The shares last sent to the page, and the watched shares' video by user.
    private var screenShares: [[String: String]] = []
    private var shareVideos: [String: VideoTrack] = [:]
    private var observers: [NSObjectProtocol] = []
    /// Background capture requires a visible PiP window on an unlocked device.
    private var isInForeground = true
    @MainActor private var protectedDataAvailable = true
    @MainActor private var visibilityTask: Task<Void, Never>?
    @MainActor private var visibilityChanged = false
    @MainActor private lazy var picture: CallPictureController = {
        let controller = CallPictureController()
        controller.onChange = { [weak self] in
            self?.updatePicture()
            self?.updateShareVisibility()
        }
        return controller
    }()

    @MainActor private func updatePicture() {
        if let local = room?.localParticipant.identity?.stringValue {
            picture.update(local: local, watched: playback.watched, foreground: isInForeground)
        } else {
            picture.clear()
        }
        cameras.updateVisibility(foreground: isInForeground, picture: picture.isVisible,
                                 unlocked: protectedDataAvailable && UIApplication.shared.isProtectedDataAvailable)
    }

    // Installed before PushKit starts, including on a background launch without a page.
    @MainActor func prepareCalls() {
        wireChannelCall()
        wireDirectCall()
        CallTransport.deliverPendingHangups()
    }

    override public func load() {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers.removeAll()
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: UIApplication.protectedDataWillBecomeUnavailableNotification,
                                            object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.protectedDataAvailable = false
                self?.updatePicture()
            }
        })
        observers.append(center.addObserver(forName: UIApplication.protectedDataDidBecomeAvailableNotification,
                                            object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.protectedDataAvailable = true
                self?.updatePicture()
            }
        })
        observers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.setInForeground(true) }
        })
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.setInForeground(false) }
        })
    }

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    // MARK: - Connect / Disconnect

    /// Connect to a LiveKit room natively.
    /// Expects: { url: string, token: string, isMuted: boolean, isDeafened: boolean }
    @objc func connect(_ call: CAPPluginCall) {
        guard let url = call.getString("url"),
              let token = call.getString("token") else {
            call.reject("url and token are required")
            return
        }

        let isMuted = call.getBool("isMuted") ?? false
        let isDeafened = call.getBool("isDeafened") ?? false
        let e2eePassphrase = call.getString("e2eePassphrase").flatMap { $0.isEmpty ? nil : $0 }
        let moveKey = call.getString("moveKey").flatMap { $0.isEmpty ? nil : $0 }

        Task { @MainActor [weak self] in
            guard let self else { return }
            if let id = call.getString("callId") {
                await self.connectDirect(call, id: id, url: url, token: token, muted: isMuted, deafened: isDeafened)
                return
            }
            guard !self.direct.occupied else {
                call.reject("Direct call in progress", Self.replacedCode)
                return
            }
            if let server = call.getString("serverUrl"), let key = call.getString("activityKey") {
                self.channelActivity = (server, key)
            } else {
                self.channelActivity = nil
            }
            self.moveKey = moveKey
            // The page's connect is the call now: a move still being followed is dropped.
            self.moves.clear()
            do {
                try await self.join(url: url, token: token, isMuted: isMuted, isDeafened: isDeafened, e2eePassphrase: e2eePassphrase)
                call.resolve(["connected": true])
            } catch is CancellationError {
                // A newer connect or a server move is the call now; the page must not end it.
                call.reject("Replaced while connecting", Self.replacedCode)
            } catch {
                call.reject("Failed to connect: \(error.localizedDescription)")
            }
        }
    }

    /// Makes this room the call, replacing the one before: the page's connect, and a move the server
    /// handed over. Throws CancellationError when replaced or left while joining.
    @MainActor
    private func join(url: String, token: String, isMuted: Bool, isDeafened: Bool, e2eePassphrase: String?,
                      directID: String? = nil) async throws {
        guard directID == direct.owner?.id else { throw CancellationError() }
        joinGeneration += 1
        let generation = joinGeneration
        // Drop ownership before disconnecting so the old room's
        // didDisconnect callback is not reported as an unexpected drop.
        if let existing = room {
            room = nil
            detachRoomMedia()
            await existing.disconnect()
        }

        guard generation == joinGeneration, directID == direct.owner?.id else { throw CancellationError() }
        if directID == nil { startChannelCall(muted: isMuted) }
        let room = Room(delegate: self)
        self.room = room
        let calls = CallManager.shared
        let audioActive = directID.map { calls.directAudioId == $0 }
            ?? (calls.channelAudioActive || AudioManager.shared.audioSession.isAutomaticConfigurationEnabled)
        routes.attach(active: audioActive)
        roomPassphrase = e2eePassphrase
        // Re-read CallKit after disconnecting the previous room. The user can mute during the wait.
        let switches = CallAudioPreferences(muted: isMuted, deafened: isDeafened)
            .applying(systemMute: directID.flatMap { CallManager.shared.muted($0) })
        self.isDeafened = switches.deafened
        mic.set(!switches.muted)
        if let directID, direct.owner?.awaitingPage == true {
            switches.save()
            CallManager.shared.setMuted(callId: directID, muted: switches.muted)
        }
        do {
            // Subscriptions are explicit, as on the web: microphones unless deafened, screen
            // shares only while watched.
            try await room.connect(
                url: url,
                token: token,
                connectOptions: ConnectOptions(autoSubscribe: false),
                roomOptions: Self.roomOptions(e2eePassphrase: e2eePassphrase)
            )
            // Left or replaced while connecting: this room is no longer the call.
            guard room === self.room else { throw CancellationError() }

            routes.refresh()
            serverDeafened = Self.isServerDeafened(room.localParticipant)
            // Not awaited: a refused publish holds for the SDK's add-track deadline, and the join is done now.
            mic.attach(RoomMic(room))
            cameras.attach(room)

            applySubscriptions(in: room, sources: [.microphone, .camera, .screenShareVideo, .screenShareAudio])
            publishScreenShares(of: room)
        } catch {
            let replaced = room !== self.room
            if !replaced {
                self.room = nil
                detachRoomMedia()
                // Cancelled for a newer move, the call goes on there: CallKit keeps it.
                if directID == nil && !Task.isCancelled { endChannelCall() }
            }
            // A room that connected and then failed must not stay connected with nobody owning it.
            await room.disconnect()
            // Left or replaced mid-connect, the SDK may still fail its own way (a timeout): not a failure of the call.
            throw replaced ? CancellationError() : error
        }
    }

    /// Disconnect from the LiveKit room.
    @objc func disconnect(_ call: CAPPluginCall) {
        Task { @MainActor in
            if let id = call.getString("callId") {
                // The page owns signalling. Cleanup may also mean another instance
                // took over, in which case a key hang-up would end its call.
                if self.direct.owner?.awaitingPage == false {
                    await self.finishDirect(id, reason: "local", report: false)
                }
                call.resolve(["disconnected": true])
                return
            }
            // A delayed channel release from End & Accept cannot dispose the new DM.
            guard self.direct.owner == nil else { call.resolve(["disconnected": true]); return }
            self.joinGeneration += 1
            self.moves.clear()
            self.endChannelCall()
            if let room = self.room {
                self.room = nil
                self.detachRoomMedia()
                await room.disconnect()
            }
            call.resolve(["disconnected": true])
        }
    }

    /// The channel's name, for the call CallKit shows. Expects: { name: string }
    @objc func setCallName(_ call: CAPPluginCall) {
        guard let name = call.getString("name"), !name.isEmpty else {
            call.reject("name is required")
            return
        }
        Task { @MainActor in
            self.callName = name
            if CallManager.shared.channelCall != nil {
                CallManager.shared.startOrRenameChannelCall(name: name, muted: !self.mic.wanted)
            }
            call.resolve()
        }
    }

    // MARK: - CallKit

    /// iOS suspends an app in the background once nothing plays or records — alone in a channel with the
    /// mic off, 20 s after leaving the screen (measured 2026-12-11) — and the call drops. Shown to CallKit
    /// as a call, it stays. CallKit owns the audio session then: the SDK's own session handling is off,
    /// and its engine waits for the session CallKit activates (LiveKit Docs/audio.md).
    private func wireChannelCall() {
        let calls = CallManager.shared
        calls.roomOwnsAudio = { [weak self] in
            MainActor.assumeIsolated { self?.routes.ownsSession ?? false }
        }
        calls.onChannelCallAudio = { [weak self] active in
            MainActor.assumeIsolated {
                guard let self, self.direct.owner == nil else { return }
                if active {
                    // Only the session coming cancels the fallback; one going belongs to no join waiting.
                    self.callKitFallback?.cancel()
                    self.callKitFallback = nil
                }
                do {
                    try AudioManager.shared.setEngineAvailability(active ? .default : .none)
                    self.routes.setActive(active)
                } catch {
                    // CallKit has already deactivated the session. Release proximity even if the engine failed.
                    if !active { self.routes.setActive(false) }
                    CallManager.record("callkit.audio.failed", code: (error as NSError).code)
                    print("[NativeVoice] engine availability not changed: \(error.localizedDescription)")
                }
                #if DEBUG
                print("[NativeVoice] CallKit session \(active ? "on" : "off"): engineRunning=\(AudioManager.shared.isEngineRunning)")
                #endif
            }
        }
        calls.onChannelCallRefused = { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.direct.owner == nil else { return }
                self.giveEngineBackToSDK()
                self.routes.setActive(true)
            }
        }
        calls.onChannelCallEndedBySystem = { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, self.direct.owner == nil, CallManager.shared.channelCall == nil else { return }
                // The page may be asleep: the call ends here, and the page leaves the channel when it can.
                self.giveEngineBackToSDK()
                self.moves.clear()
                if let room = self.room {
                    self.room = nil
                    self.detachRoomMedia()
                    await room.disconnect()
                }
                self.notifyListeners("nativeVoiceEndedBySystem", data: [:])
            }
        }
        calls.onChannelCallMutedBySystem = { [weak self] muted in
            Task { @MainActor [weak self] in
                guard let self, self.direct.owner == nil else { return }
                // An unmute while this engine may not publish the mic is not the user's: CallKit follows
                // the voice-processing input's mute, which resets when the mic permission goes (a move's
                // hand-over, a server mute), and iOS reports that as an unmute (measured 2026-12-12). The
                // user's switch stays, and CallKit is put back to it. Only once the room is in: until the
                // join answers, the SDK reports no permission at all (canPublish false by default), and a
                // real unmute pressed while connecting is recorded instead (SerialMic applies it when allowed).
                if !muted, let room = self.room, room.connectionState == .connected,
                   !Self.mayPublishMic(room.localParticipant.permissions) {
                    CallManager.shared.setChannelCallMuted(!self.mic.wanted)
                    return
                }
                self.mic.set(!muted)
                CallAudioPreferences(muted: muted, deafened: self.isDeafened).save()
                self.notifyListeners("nativeVoiceMutedBySystem", data: ["muted": muted])
            }
        }
    }

    /// Starts the CallKit call for a join, or renames it for a move or a switch.
    @MainActor
    private func startChannelCall(muted: Bool) {
        if CallManager.shared.channelCall == nil {
            AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = false
            do {
                try AudioManager.shared.setEngineAvailability(.none)
            } catch {
                CallManager.record("callkit.audio.failed", code: (error as NSError).code)
                print("[NativeVoice] engine not held for CallKit: \(error.localizedDescription)")
            }
            callKitFallback?.cancel()
            callKitFallback = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 3_000_000_000) // cancelled: the session came
                guard let self, !Task.isCancelled else { return }
                print("[NativeVoice] CallKit did not activate the session; the SDK runs the audio")
                self.giveEngineBackToSDK()
                self.routes.setActive(true)
            }
        }
        CallManager.shared.startOrRenameChannelCall(name: callName, muted: muted)
    }

    @MainActor
    private func endChannelCall() {
        CallManager.shared.endChannelCall()
        giveEngineBackToSDK()
    }

    /// The SDK's own session handling, as without CallKit.
    @MainActor
    private func giveEngineBackToSDK() {
        callKitFallback?.cancel()
        callKitFallback = nil
        AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = true
        do {
            try AudioManager.shared.setEngineAvailability(.default)
        } catch {
            CallManager.record("callkit.audio.failed", code: (error as NSError).code)
            print("[NativeVoice] engine availability not restored: \(error.localizedDescription)")
        }
    }

    // MARK: - Mic / Deafen

    /// Sync even when there is no room. This never switches a live microphone.
    @objc func setCallPreferences(_ call: CAPPluginCall) {
        guard let muted = call.getBool("muted"), let deafened = call.getBool("deafened") else {
            return call.reject("Missing call preferences")
        }
        Task { @MainActor in
            if self.direct.owner?.awaitingPage != true {
                CallAudioPreferences(muted: muted, deafened: deafened).save()
            }
            call.resolve()
        }
    }

    /// Enable or disable the microphone.
    /// Expects: { enabled: boolean }
    @objc func setMicEnabled(_ call: CAPPluginCall) {
        guard let enabled = call.getBool("enabled") else {
            call.reject("enabled is required")
            return
        }

        Task { @MainActor in
            guard self.direct.owner?.id == call.getString("callId") else { return call.resolve() }
            guard self.room != nil else {
                call.reject("Not connected")
                return
            }
            if let id = self.direct.owner?.id {
                CallManager.shared.setMuted(callId: id, muted: !enabled)
            } else {
                CallManager.shared.setChannelCallMuted(!enabled)
            }
            // While joining it is only recorded; otherwise this resolves once the switch is done.
            self.mic.set(enabled)
            await self.mic.settled()
            call.resolve(["micEnabled": enabled])
        }
    }

    /// Enable or disable all remote audio (deafen).
    /// Expects: { deafened: boolean }
    @objc func setDeafened(_ call: CAPPluginCall) {
        guard let deafened = call.getBool("deafened") else {
            call.reject("deafened is required")
            return
        }

        Task { @MainActor in
            guard self.direct.owner?.id == call.getString("callId") else { return call.resolve() }
            self.changeLocalDeafen(deafened)
            call.resolve(["deafened": deafened])
        }
    }

    @MainActor private func changeLocalDeafen(_ deafened: Bool) {
        isDeafened = deafened
        guard let room else { return }
        applySubscriptions(in: room, sources: [.microphone])
        room.remoteParticipants.values.forEach { applyGains(to: $0) }
    }

    /// Keep unmasked preferences so a CallKit unmute can restore audio without the page.
    /// Expects: { microphone: { [userId]: gain }, screenShare: { [userId]: gain }, fallback: gain }
    @objc func setRemoteVolumes(_ call: CAPPluginCall) {
        let microphone = Self.gains(from: call.getObject("microphone"))
        let screenShare = Self.gains(from: call.getObject("screenShare"))
        let fallback = call.getDouble("fallback") ?? 1

        Task { @MainActor in
            self.playback.microphone = microphone
            self.playback.screenShare = screenShare
            self.playback.fallback = fallback
            if let room = self.room {
                for participant in room.remoteParticipants.values {
                    self.applyGains(to: participant)
                }
            }
            call.resolve()
        }
    }

    /// Check if currently connected.
    @objc func isConnected(_ call: CAPPluginCall) {
        let connected = room?.connectionState == .connected
        call.resolve(["connected": connected])
    }

    private static func routeData(_ state: CallAudioRoute.State) -> [String: Any] {
        func nullable(_ id: String?) -> Any { id as Any? ?? NSNull() }
        let devices = state.devices.map { device -> [String: Any] in
            var row: [String: Any] = ["id": device.id, "kind": device.kind, "selectable": device.kind != "other"]
            row["name"] = device.name
            return row
        }
        return [
            "generation": state.generation, "revision": state.revision, "status": state.status,
            "devices": devices, "currentId": nullable(state.currentId), "pendingId": nullable(state.pendingId),
            "preferred": ["kind": state.preferredKind, "id": nullable(state.preferredId)]
        ]
    }

    @objc func getAudioRouteState(_ call: CAPPluginCall) {
        Task { @MainActor in
            self.routes.refresh()
            call.resolve(Self.routeData(self.routes.state))
        }
    }

    @objc func selectAudioRoute(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let generation = call.getInt("generation"),
              let revision = call.getInt("revision") else {
            return call.reject("id, generation and revision are required", "unavailable")
        }
        Task { @MainActor in
            self.routes.select(id: id, generation: generation, revision: revision) { error in
                if let error { call.reject("Audio device change failed", error) }
                else { call.resolve(Self.routeData(self.routes.state)) }
            }
        }
    }

    @objc func getCameraState(_ call: CAPPluginCall) {
        Task { @MainActor in call.resolve(self.cameras.state) }
    }

    @objc func changeCamera(_ call: CAPPluginCall) {
        guard let generation = call.getInt("generation"), let enabled = call.getBool("enabled") else {
            return call.reject("Missing camera request")
        }
        Task { @MainActor in
            do {
                try await self.cameras.change(generation: generation, enabled: enabled, flip: call.getBool("flip") ?? false)
                call.resolve()
            } catch { call.reject("Camera unavailable") }
        }
    }

    @objc func setHiddenCameras(_ call: CAPPluginCall) {
        guard let generation = call.getInt("generation"), let ids = call.getArray("userIds") as? [String] else {
            return call.reject("Missing camera visibility")
        }
        Task { @MainActor in
            guard let room = self.room, self.cameras.hide(ids, generation: generation) else {
                return call.reject("Room changed")
            }
            self.applySubscriptions(in: room, sources: [.camera])
            call.resolve()
        }
    }

    @objc func setCameraLayout(_ call: CAPPluginCall) {
        layoutVideo(call, on: .cameras)
    }

    /// Expects: { key, kind: "none" | "blur" | "image", landscape?, portrait? } with base64 images.
    /// Resolves { needsImages: true } when it does not hold the images of that key yet.
    @objc func setCameraEffect(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), let kind = call.getString("kind") else {
            return call.reject("Missing camera effect")
        }
        let images = call.getString("landscape").flatMap { landscape in
            call.getString("portrait").map { (landscape, $0) }
        }
        DispatchQueue.global(qos: .userInitiated).async {
            switch CameraEffect.shared.choose(key: key, kind: kind, images: images) {
            case .chosen: call.resolve(["needsImages": false])
            case .needsImages: call.resolve(["needsImages": true])
            case .unusable: call.reject("Camera effect unavailable")
            }
        }
    }

    @objc func openCameraPreview(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                try await self.cameras.openPreview()
                call.resolve()
            } catch { call.reject("Camera unavailable") }
        }
    }

    @objc func closeCameraPreview(_ call: CAPPluginCall) {
        Task { @MainActor in
            self.cameras.closePreview()
            call.resolve()
        }
    }

    @objc func setCameraPreviewLayout(_ call: CAPPluginCall) {
        layoutVideo(call, on: .preview)
    }

    @objc func hideCameras(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            NativeShareVideo.cameras.hide()
            self.updatePicture()
            call.resolve()
        }
    }

    public func room(_ room: Room, participant: Participant, trackPublication: TrackPublication, didUpdateIsMuted isMuted: Bool) {
        Task { @MainActor in self.cameras.refresh(room) }
    }

    public func room(_ room: Room, didUpdateConnectionState connectionState: ConnectionState, from oldConnectionState: ConnectionState) {
        Task { @MainActor in
            guard room === self.room else { return }
            if connectionState != .connected { self.speech.stop() }
            self.cameras.refresh(room)
        }
    }

    // MARK: - Screen shares

    /// The users whose screen shares (video and audio) are received.
    /// Expects: { userIds: string[] }
    @objc func setWatchedScreenShares(_ call: CAPPluginCall) {
        guard let userIds = call.getArray("userIds") as? [String] else {
            call.reject("userIds is required")
            return
        }
        Task { @MainActor in
            guard let room = self.room,
                  self.playback.watch(userIds, callID: call.getString("callId"), ownerID: self.direct.owner?.id)
            else { return call.resolve() }
            self.applySubscriptions(in: room, sources: [.screenShareVideo, .screenShareAudio])
            self.updatePicture()
            call.resolve()
        }
    }

    /// Where to draw each watched share, in the page's CSS px (== points).
    /// Expects: { clip, shares: { [userId]: rect | null }, holes: rect[], cornerRadius }
    @objc func setScreenShareLayout(_ call: CAPPluginCall) {
        layoutVideo(call, on: .shared)
    }

    private func layoutVideo(_ call: CAPPluginCall, on layer: NativeShareVideo.Layer) {
        let clip = Self.rect(from: call.getObject("clip"))
        var rects: [String: CGRect] = [:]
        for (userId, value) in call.getObject("shares") ?? [:] {
            if let rect = Self.rect(from: value as? JSObject) { rects[userId] = rect }
        }
        let holes = (call.getArray("holes") ?? []).compactMap { value -> NativeShareVideo.Hole? in
            guard let hole = value as? JSObject, let rect = Self.rect(from: hole) else { return nil }
            return .init(rect: rect, radius: CGFloat((hole["radius"] as? NSNumber)?.doubleValue ?? 0))
        }
        let radius = CGFloat(call.getDouble("cornerRadius") ?? 0)
        // Preserve bridge order across a tab's hide and its replacement's first layout.
        DispatchQueue.main.async {
            let surface = layer.surface
            if let webView = self.webView { surface.attach(to: webView) }
            surface.layout(clip: clip, rects: rects, holes: holes, cornerRadius: radius)
            self.updatePicture()
            call.resolve()
        }
    }

    @objc func hideScreenShares(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            NativeShareVideo.shared.hide()
            self.updatePicture()
            call.resolve()
        }
    }

    @objc func getScreenShares(_ call: CAPPluginCall) {
        Task { @MainActor in call.resolve(["shares": self.screenShares]) }
    }

    /// A watched share's receiver counters (inbound-rtp), as the page's stats overlay reads them on
    /// the web. Resolves { stats: null } until the SDK has a reading (it samples once a second).
    /// Expects: { userId }
    @objc func getScreenShareStats(_ call: CAPPluginCall) {
        guard let userId = call.getString("userId") else {
            call.reject("userId is required")
            return
        }
        Task { @MainActor in
            guard let statistics = self.shareVideos[userId]?.statistics,
                  let inbound = statistics.inboundRtpStream.first else {
                call.resolve(["stats": NSNull()])
                return
            }
            var stats: [String: Any] = ["timestamp": inbound.timestamp / 1000]
            if let value = inbound.framesDecoded { stats["framesDecoded"] = value }
            if let value = inbound.bytesReceived { stats["bytesReceived"] = value }
            if let value = inbound.frameWidth { stats["frameWidth"] = value }
            if let value = inbound.frameHeight { stats["frameHeight"] = value }
            if let value = inbound.framesDropped { stats["framesDropped"] = value }
            if let value = inbound.decoderImplementation { stats["decoderImplementation"] = value }
            if let codecId = inbound.codecId,
               let mimeType = statistics.codec.first(where: { $0.id == codecId })?.mimeType {
                stats["mimeType"] = mimeType
            }
            call.resolve(["stats": stats])
        }
    }

    // MARK: - Private Helpers

    /// Decrypts what is published encrypted, and only that. The desktop's smooth shares are E2EE
    /// (native/game-capture, AES-GCM with the room passphrase); every other track in the room is not.
    /// The SDK puts a cryptor only on tracks whose publication says encrypted, and declaring our own
    /// publications unencrypted (`.none`) keeps the microphone plain, as it is. EncryptionOptions also
    /// encrypts the data this client sends; it sends none, and data that arrives unencrypted (the
    /// server's move hand-over) is delivered as before.
    private static func roomOptions(e2eePassphrase: String?) -> RoomOptions {
        // RoomCameras pauses and resumes only the publication it owns, including PiP.
        guard let e2eePassphrase else { return RoomOptions(suspendLocalVideoTracksInBackground: false) }
        // A shared key with LiveKit's default salt, as the web's ExternalE2EEKeyProvider and the helper.
        let keys = BaseKeyProvider(isSharedKey: true, sharedKey: e2eePassphrase)
        return RoomOptions(suspendLocalVideoTracksInBackground: false,
                           encryptionOptions: EncryptionOptions(keyProvider: keys, encryptionType: .none))
    }

    private static func rect(from object: JSObject?) -> CGRect? {
        guard let object,
              let x = object["x"] as? Double,
              let y = object["y"] as? Double,
              let width = object["width"] as? Double,
              let height = object["height"] as? Double else { return nil }
        return CGRect(x: x, y: y, width: width, height: height)
    }

    private static func userId(of participant: Participant) -> String? {
        guard let identity = participant.identity?.stringValue else { return nil }
        return identity.hasSuffix(screenShareSuffix) ? String(identity.dropLast(screenShareSuffix.count)) : identity
    }

    /// Each subscription change is a signal message, so a change touches only the sources it is about.
    @MainActor
    private func applySubscriptions(in room: Room, sources: Set<Track.Source>) {
        for participant in room.remoteParticipants.values {
            for case let publication as RemoteTrackPublication in participant.trackPublications.values
            where sources.contains(publication.source) {
                applySubscription(to: publication, of: participant)
            }
        }
    }

    @MainActor
    private func applySubscription(to publication: RemoteTrackPublication, of participant: RemoteParticipant) {
        let wanted: Bool
        switch publication.source {
        case .camera:
            wanted = participant.identity.map { !cameras.hidden.contains($0.stringValue) } ?? false
        case .microphone:
            wanted = !isDeafened
        case .screenShareVideo, .screenShareAudio:
            wanted = Self.userId(of: participant).map { playback.watched.contains($0) } ?? false
        default:
            return
        }
        Task {
            do {
                try await publication.set(subscribed: wanted)
            } catch {
                print("[NativeVoice] subscription change failed: \(error.localizedDescription)")
            }
        }
    }

    /// Every screen share published in the room, sent whole when it changes.
    @MainActor
    private func publishScreenShares(of room: Room) {
        var shares: [[String: String]] = []
        var published = Set<String>()
        for participant in room.remoteParticipants.values {
            guard let userId = Self.userId(of: participant) else { continue }
            for publication in participant.trackPublications.values where publication.source == .screenShareVideo {
                published.insert(userId)
                shares.append([
                    "userId": userId,
                    "identity": participant.identity?.stringValue ?? userId,
                    "trackName": publication.name,
                ])
            }
        }
        // Unpublish/disconnect can precede the unsubscribe callback. Do not
        // leave a departed participant's last frame pinned outside the app.
        for id in Set(shareVideos.keys).subtracting(published) {
            shareVideos.removeValue(forKey: id)
            NativeShareVideo.shared.setTrack(nil, for: id)
        }
        updatePicture()
        guard shares != screenShares else { return }
        screenShares = shares
        notifyListeners("nativeVoiceScreenShares", data: ["shares": shares])
    }

    /// Retire the room's media and observers before awaiting disconnect.
    @MainActor
    private func detachRoomMedia() {
        speech.stop()
        routes.detach()
        mic.detach()
        visibilityTask?.cancel()
        visibilityTask = nil
        visibilityChanged = false
        picture.clear()
        playback.leaveRoom()
        cameras.detach()
        shareVideos.removeAll()
        NativeShareVideo.shared.teardown()
        if !screenShares.isEmpty {
            screenShares = []
            notifyListeners("nativeVoiceScreenShares", data: ["shares": screenShares])
        }
    }

    @MainActor
    private func setInForeground(_ foreground: Bool) {
        isInForeground = foreground
        CameraEffect.shared.setInForeground(foreground)
        if foreground {
            routes.refresh()
            CallTransport.deliverPendingHangups()
            offerDirectCall()
        }
        updatePicture()
        updateShareVisibility()
    }

    @MainActor private func updateShareVisibility() {
        // LiveKit rejects overlapping track-setting writes. PiP start and
        // backgrounding can arrive in either order, so drain the latest state.
        guard let room else { return }
        visibilityChanged = true
        guard visibilityTask == nil else { return }
        visibilityTask = Task { @MainActor in
            defer { if !Task.isCancelled { self.visibilityTask = nil } }
            while self.visibilityChanged && !Task.isCancelled && self.room === room {
                self.visibilityChanged = false
                for participant in room.remoteParticipants.values {
                    for case let publication as RemoteTrackPublication in participant.trackPublications.values
                    where publication.source == .screenShareVideo && publication.isSubscribed {
                        guard !Task.isCancelled, self.room === room else { return }
                        let enabled = self.isInForeground || self.picture.keepsPlaying(publication.track)
                        do {
                            try await publication.set(enabled: enabled)
                        } catch {
                            if !Task.isCancelled { print("[NativeVoice] share visibility change failed") }
                        }
                    }
                }
            }
        }
    }

    private static func gains(from object: JSObject?) -> [String: Double] {
        guard let object else { return [:] }
        var gains: [String: Double] = [:]
        for (userId, value) in object {
            switch value {
            case let number as NSNumber: gains[userId] = number.doubleValue
            case let number as Double: gains[userId] = number
            case let number as Int: gains[userId] = Double(number)
            default: continue
            }
        }
        return gains
    }

    /// The participant's microphone and screen-share audio, at the gain the page asked for.
    @MainActor
    private func applyGains(to participant: RemoteParticipant) {
        guard let userId = Self.userId(of: participant) else { return }
        for publication in participant.trackPublications.values {
            applyGain(to: publication, of: userId)
        }
    }

    /// Only a subscribed audio track has a volume; the rest wait for didSubscribeTrack. Silent while the
    /// server keeps this user deafened; the page's gains come back when it lifts.
    @MainActor
    private func applyGain(to publication: TrackPublication, of userId: String) {
        guard let track = publication.track as? RemoteAudioTrack else { return }
        switch publication.source {
        case .microphone:
            track.volume = playback.gain(for: userId, share: false, deafened: isDeafened || serverDeafened)
        case .screenShareAudio:
            track.volume = playback.gain(for: userId, share: true, deafened: isDeafened || serverDeafened)
        default:
            break
        }
    }

    /// Whether the server keeps this participant deafened (`serverDeafenedAttribute` is "1").
    private static func isServerDeafened(_ participant: Participant) -> Bool {
        participant.attributes[Self.serverDeafenedAttribute] == "1"
    }

    /// The server deafened or undeafened this user: applied here, whether or not the page is awake.
    /// Optional in the protocol, so the selector is spelled out.
    @objc(room:participant:didUpdateAttributes:)
    public func room(_ room: Room, participant: Participant, didUpdateAttributes attributes: [String: String]) {
        Task { @MainActor in
            guard room === self.room, participant === room.localParticipant else { return }
            let deafened = Self.isServerDeafened(participant)
            guard deafened != self.serverDeafened else { return }
            self.serverDeafened = deafened
            for remote in room.remoteParticipants.values {
                self.applyGains(to: remote)
            }
        }
    }

    // MARK: - RoomDelegate

    /// Everyone speaking now, this device included, sent whole on every change. The page keeps no
    /// LiveKit room on iOS, so this is its only source for who is talking. Optional in the
    /// protocol, so the selector is spelled out: a mismatched signature would compile and never run.
    @objc(room:didUpdateSpeakingParticipants:)
    public func room(_ room: Room, didUpdateSpeakingParticipants participants: [Participant]) {
        let userIds = participants.compactMap { $0.identity?.stringValue }
        Task { @MainActor in
            guard room === self.room else { return }
            self.reportSpeech(room, speaking: participants.contains { $0 === room.localParticipant })
            self.notifyListeners("nativeVoiceActiveSpeakers", data: ["userIds": userIds])
        }
    }

    /// A new track plays at unity gain: someone joined, or everyone came back after a deafen. It
    /// gets its user's volume here. Optional in the protocol, so the selector is spelled out.
    @objc(room:participant:didSubscribeTrack:)
    public func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication) {
        Task { @MainActor in
            guard room === self.room, let identity = Self.userId(of: participant) else { return }
            #if DEBUG
            print("[NativeVoice] subscribed \(identity) \(publication.source): engineRunning=\(AudioManager.shared.isEngineRunning) availability=\(AudioManager.shared.engineAvailability)")
            #endif
            self.cameras.refresh(room)
            self.applyGain(to: publication, of: identity)
            guard publication.source == .screenShareVideo,
                  let track = publication.track as? VideoTrack,
                  let userId = Self.userId(of: participant) else { return }
            if !self.isInForeground { self.updateShareVisibility() }
            // Read by the stats overlay; sampled by the SDK once a second while on.
            await track.set(reportStatistics: true)
            // Unsubscribed during the await (watching stopped): the dead track must not come back.
            guard room === self.room, publication.isSubscribed, publication.track === track else { return }
            self.shareVideos[userId] = track
            NativeShareVideo.shared.setTrack(track, for: userId)
            self.updatePicture()
        }
    }

    @objc(room:participant:didUnsubscribeTrack:)
    public func room(_ room: Room, participant: RemoteParticipant, didUnsubscribeTrack publication: RemoteTrackPublication) {
        Task { @MainActor in
            self.cameras.refresh(room)
            guard room === self.room, publication.source == .screenShareVideo,
                  let userId = Self.userId(of: participant) else { return }
            // A track already replaced by a newer one stays.
            if let current = self.shareVideos[userId], let gone = publication.track, current !== gone { return }
            self.shareVideos[userId] = nil
            NativeShareVideo.shared.setTrack(nil, for: userId)
            self.updatePicture()
        }
    }

    /// A track published after we joined: a mic is received unless deafened, a share while watched.
    /// Subscriptions are explicit (autoSubscribe off), and a full reconnect rebuilds the remote
    /// publications unsubscribed: without this the call came back with the mic sending and nothing
    /// heard (measured 2026-12-13, Wi-Fi off and on: full reconnect, 1 remote mic, 0 subscribed).
    /// Scanned again, as Android does on Reconnected, with the server-deafen attribute the rejoin brought.
    @objc(room:didCompleteReconnectWithMode:)
    public func room(_ room: Room, didCompleteReconnectWithMode reconnectMode: ReconnectMode) {
        Task { @MainActor in
            guard room === self.room else { return }
            self.routes.refresh()
            self.cameras.refresh(room)
            self.serverDeafened = Self.isServerDeafened(room.localParticipant)
            self.applySubscriptions(in: room, sources: [.microphone, .camera, .screenShareVideo, .screenShareAudio])
            room.remoteParticipants.values.forEach { self.applyGains(to: $0) }
            self.publishScreenShares(of: room)
            self.offerDirectCall()
        }
    }

    @objc(room:remoteParticipant:didPublishTrack:)
    public func room(_ room: Room, participant: RemoteParticipant, didPublishTrack publication: RemoteTrackPublication) {
        Task { @MainActor in
            guard room === self.room else { return }
            self.cameras.refresh(room)
            self.applySubscription(to: publication, of: participant)
            if publication.source == .screenShareVideo { self.publishScreenShares(of: room) }
        }
    }

    @objc(room:remoteParticipant:didUnpublishTrack:)
    public func room(_ room: Room, participant: RemoteParticipant, didUnpublishTrack publication: RemoteTrackPublication) {
        Task { @MainActor in
            self.cameras.refresh(room)
            guard room === self.room, publication.source == .screenShareVideo else { return }
            self.publishScreenShares(of: room)
        }
    }

    @objc(room:participantDidConnect:)
    public func room(_ room: Room, participantDidConnect participant: RemoteParticipant) {
        // A silent participant may never produce a track event.
        Task { @MainActor in self.cameras.refresh(room) }
    }

    @objc(room:participantDidDisconnect:)
    public func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant) {
        Task { @MainActor in
            guard room === self.room else { return }
            self.cameras.refresh(room)
            self.publishScreenShares(of: room)
        }
    }

    /// Server unmute: the mic permission is back, and the mic returns if the page still wants it.
    @objc(room:participant:didUpdatePermissions:)
    public func room(_ room: Room, participant: Participant, didUpdatePermissions permissions: ParticipantPermissions) {
        Task { @MainActor in
            guard room === self.room, participant === room.localParticipant else { return }
            self.cameras.refresh(room)
            self.mic.refresh()
        }
    }

    /// A move the server handed over in this room (server/services/voice_move_handover.go), followed
    /// while the page may be asleep. Optional in the protocol, so the selector is spelled out.
    @objc(room:participant:didReceiveData:forTopic:encryptionType:)
    public func room(_ room: Room, participant: RemoteParticipant?, didReceiveData data: Data, forTopic topic: String, encryptionType: EncryptionType) {
        guard topic == VoiceMove.topic else { return }
        Task { @MainActor [weak self] in self?.offerMove(in: room, sentBy: participant, data: data) }
    }

    /// Only the server may send a move: a member's packet arrives with its participant, and a move from
    /// a member could send our microphone to a room of its choosing.
    @MainActor
    private func offerMove(in room: Room, sentBy participant: RemoteParticipant?, data: Data) {
        guard room === self.room else { return }
        guard participant == nil else {
            print("[NativeVoice] move ignored: sent by a participant, not the server")
            return
        }
        guard let parsed = VoiceMove(data, moveKey: moveKey) else {
            print("[NativeVoice] move ignored: not understood, or not signed with this user's key")
            return
        }
        let move = parsed.withPassphrase(from: roomPassphrase)
        if parsed.e2eeSealed != nil, move.e2eePassphrase == nil {
            print("[NativeVoice] move passphrase does not open with this room's; joining without it")
        }
        moves.offer(move)
    }

    /// Joins a move's target with the switches as they are now, not when the move arrived.
    @MainActor
    private func followMove(_ move: VoiceMove) async throws {
        print("[NativeVoice] following move seq=\(move.seq) to channel \(move.channelId)")
        if !move.channelName.isEmpty { callName = move.channelName }
        try await join(url: move.url, token: move.token, isMuted: !mic.wanted,
                       isDeafened: isDeafened, e2eePassphrase: move.e2eePassphrase)
    }

    /// A room's microphone, as SerialMic switches it.
    @MainActor
    private final class RoomMic: MicTarget {
        private let room: Room
        init(_ room: Room) { self.room = room }
        var mayPublish: Bool { NativeVoicePlugin.mayPublishMic(room.localParticipant.permissions) }
        var isEnabled: Bool { room.localParticipant.isMicrophoneEnabled() }
        func setEnabled(_ enabled: Bool) async throws {
            try await room.localParticipant.setMicrophone(enabled: enabled)
        }
    }

    /// An empty source list allows every source (LiveKit).
    private static func mayPublishMic(_ permissions: ParticipantPermissions) -> Bool {
        permissions.canPublish &&
            (permissions.canPublishSources.isEmpty || permissions.canPublishSources.contains(Track.Source.microphone.rawValue))
    }

    /// Fires after the SDK's own reconnects are exhausted or the server removed us.
    /// Intentional disconnects drop ownership first, so `room` no longer matches.
    public func room(_ room: Room, didDisconnectWithError error: LiveKitError?) {
        Task { @MainActor [weak self] in
            guard let self, room === self.room else { return }
            let camera = self.cameras.state
            // Lent to the photo screen it still belongs on the air.
            let video = camera["paused"] as? Bool == true ||
                (camera["cameras"] as? [String])?.contains(camera["localId"] as? String ?? "") == true
            self.room = nil
            self.detachRoomMedia()
            if let owner = self.direct.owner {
                switch CallDrop.of(pushedOut: error?.type == .duplicateIdentity, owner: owner,
                                   foreground: UIApplication.shared.applicationState == .active) {
                case .rejoin:
                    await self.recoverRoom(owner, video: video, front: camera["front"] as? Bool ?? true)
                case .moved:
                    await self.finishDirect(owner.id, reason: Self.movedReason, moved: true)
                case .end:
                    await self.finishDirect(owner.id, reason: "failed")
                case .page:
                    self.direct.awaitRejoin { [weak self] id in
                        await self?.finishDirect(id, reason: "failed")
                    }
                    self.directEvent("dropped", owner.id)
                }
                return
            }
            self.notifyListeners("nativeVoiceDisconnected", data: [
                "error": error?.localizedDescription ?? ""
            ])
        }
    }
}

/// A move to another voice channel as the server hands it over (moveHandoverMessage): everything
/// needed to join the target while the page sleeps. Mirrors Android's VoiceMove.kt. It comes in an
/// envelope MACed with this user's move key (MoveAuth); the target's E2EE passphrase comes sealed
/// (e2eeSealed): the message passes through the SFU.
private struct VoiceMove: CustomStringConvertible {
    /// server MoveHandoverTopic.
    static let topic = "mqvi.voice.move"
    /// server moveHandoverVersion.
    static let version = 3

    let seq: Int
    let channelId: String
    /// Empty from a server that names none; the page then keeps the call's own server.
    let serverId: String
    let channelName: String
    let url: String
    let token: String
    let e2eeSealed: String?
    /// The target's passphrase, once opened with withPassphrase(from:).
    private(set) var e2eePassphrase: String?

    /// Nil for anything that is not a complete move of this version whose MAC verifies under moveKey
    /// (hex; nil when the page gave none: then nothing is followed).
    init?(_ data: Data, moveKey: String?) {
        guard let envelope = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], // not JSON: not a move
              (envelope["v"] as? Int) == Self.version,
              let body = envelope["move"] as? String,
              let mac = envelope["mac"] as? String,
              let moveKey, MoveAuth.verifies(move: body, macHex: mac, keyHex: moveKey),
              let json = (try? JSONSerialization.jsonObject(with: Data(body.utf8))) as? [String: Any], // signed, so ours: never malformed
              let seq = json["seq"] as? Int, seq > 0,
              let channelId = json["channel_id"] as? String, !channelId.isEmpty,
              let url = json["url"] as? String, !url.isEmpty,
              let token = json["token"] as? String, !token.isEmpty else { return nil }
        self.seq = seq
        self.channelId = channelId
        serverId = json["server_id"] as? String ?? ""
        channelName = json["channel_name"] as? String ?? ""
        self.url = url
        self.token = token
        e2eeSealed = (json["e2ee_sealed"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    }

    /// This move with the target's passphrase opened with the old room's, which this engine holds and the
    /// SFU never sees. One that does not open is no forgery (the MAC covered the whole move), only keys out
    /// of step: the server keeps passphrases in memory, so after a restart the room has a new one while this
    /// engine holds the old. The move is followed without it; encrypted shares stay dark until the call is
    /// joined again, as when the server had none to seal with.
    func withPassphrase(from oldPassphrase: String?) -> VoiceMove {
        guard let sealed = e2eeSealed else { return self }
        var move = self
        move.e2eePassphrase = oldPassphrase.flatMap {
            MovePassphrase.open(sealedHex: sealed, oldPassphrase: $0, channelId: channelId)
        }
        return move
    }

    /// What the page's move events name.
    var event: [String: Any] {
        ["channelId": channelId, "serverId": serverId, "channelName": channelName, "seq": seq]
    }

    // The token and the passphrase are credentials: kept out of logs.
    var description: String { "VoiceMove(seq: \(seq), channelId: \(channelId))" }
}

// MARK: - move-seal (checked against the server's vectors by scripts/check-move-seal.sh)

/// Verifies what server signMove signs: HMAC-SHA256 of the move's bytes under this user's move key,
/// which only this user is given. A member could send a move too, and the SDK reports no participant
/// for a sender it does not know yet; it cannot compute another user's key.
enum MoveAuth {
    static func verifies(move: String, macHex: String, keyHex: String) -> Bool {
        guard !move.isEmpty, let key = moveBytes(fromHex: keyHex), !key.isEmpty,
              let mac = moveBytes(fromHex: macHex) else { return false }
        return HMAC<SHA256>.isValidAuthenticationCode(mac, authenticating: Data(move.utf8), using: SymmetricKey(data: key))
    }
}

/// Opens what server sealMovePassphrase seals: HKDF-SHA256 (empty salt, info "mqvi.voice.move.v2") of
/// the old room's passphrase → AES-256-GCM key; hex of nonce ‖ ciphertext ‖ tag; the channel id authenticated.
enum MovePassphrase {
    static func open(sealedHex: String, oldPassphrase: String, channelId: String) -> String? {
        guard let sealed = moveBytes(fromHex: sealedHex), sealed.count >= 12 + 16 else { return nil }
        let key = HKDF<SHA256>.deriveKey(
            inputKeyMaterial: SymmetricKey(data: Data(oldPassphrase.utf8)),
            info: Data("mqvi.voice.move.v2".utf8),
            outputByteCount: 32
        )
        guard let box = try? AES.GCM.SealedBox(combined: sealed), // malformed: not ours
              let plain = try? AES.GCM.open(box, using: key, authenticating: Data(channelId.utf8)) // wrong key or channel
        else { return nil }
        return String(data: plain, encoding: .utf8)
    }
}

func moveBytes(fromHex hex: String) -> Data? {
    guard hex.count % 2 == 0 else { return nil }
    var out = Data(capacity: hex.count / 2)
    var index = hex.startIndex
    while index < hex.endIndex {
        let next = hex.index(index, offsetBy: 2)
        guard let byte = UInt8(hex[index..<next], radix: 16) else { return nil }
        out.append(byte)
        index = next
    }
    return out
}

// MARK: - move-seal end

// MARK: - Direct calls

@MainActor
private extension NativeVoicePlugin {
    func wireDirectCall() {
        let calls = CallManager.shared
        calls.onDirectAnswer = { [weak self] ring in
            MainActor.assumeIsolated {
                guard let self, self.direct.begin(ring.callId) else {
                    calls.endCall(callId: ring.callId, reason: "failed")
                    return
                }
                let attempt = self.direct.generation
                Task { await self.answer(ring, attempt: attempt) }
            }
        }
        calls.onDirectAudio = { [weak self] id, active in
            MainActor.assumeIsolated {
                guard self?.direct.owner?.id == id else { return }
                do {
                    try AudioManager.shared.setEngineAvailability(active ? .default : .none)
                    self?.routes.setActive(active)
                } catch {
                    Task { await self?.finishDirect(id, reason: "failed") }
                }
            }
        }
        calls.onMutedBySystem = { [weak self] id, muted in
            MainActor.assumeIsolated {
                guard let self, self.direct.owner?.id == id else { return }
                if !muted && self.isDeafened {
                    self.changeLocalDeafen(false)
                }
                self.mic.set(!muted)
                CallAudioPreferences(muted: muted, deafened: self.isDeafened).save()
                self.notifyListeners("nativeVoiceMutedBySystem", data: ["muted": muted, "callId": id])
            }
        }
        calls.onEndedBySystem = { [weak self] id in
            Task { @MainActor in await self?.finishDirect(id, reason: nil) }
        }
    }

    var adoptableOwner: DirectOwner? {
        let state = room?.connectionState
        return direct.adoptable(live: state == .connected || state == .reconnecting,
                                foreground: UIApplication.shared.applicationState == .active)
    }

    func offerDirectCall() {
        if let owner = adoptableOwner, owner.awaitingPage { directEvent("adopt", owner.id) }
    }

    func directEvent(_ kind: String, _ id: String) {
        notifyListeners("nativeDirectCall", data: ["kind": kind, "callId": id])
    }

    func answer(_ ring: RingAction, attempt: Int) async {
        let id = ring.callId
        var generation = attempt
        do {
            guard direct.generation == attempt, direct.pending == id else { return }
            let session = AVAudioSession.sharedInstance()
            if session.recordPermission == .undetermined && UIApplication.shared.applicationState != .background {
                await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                    session.requestRecordPermission { _ in done.resume() }
                }
            }
            guard direct.generation == attempt, direct.pending == id else { return }
            guard session.recordPermission == .granted else {
                CallManager.record("callkit.answer.permission_denied")
                CallTransport.decline(ring)
                throw CancellationError()
            }
            let (owner, url, token) = try await CallTransport.answer(ring)
            // Never cancel an answer request in flight. Release an already accepted call
            // if the user hung up or the provider reset before the response arrived.
            guard direct.generation == attempt, CallManager.shared.directId == id, direct.claim(owner) else {
                if let key = owner.endKey { CallTransport.hangup(id: id, key: key, server: owner.server) }
                throw CancellationError()
            }
            generation = direct.generation
            direct.startHeartbeat(video: ring.video, pulse: CallTransport.keepAlive)
            let preferences = CallAudioPreferences()
            try await joinDirect(owner, url: url, token: token, muted: preferences.muted, deafened: preferences.deafened)
            if direct.generation == generation { offerDirectCall() }
        } catch {
            if direct.generation == generation {
                if !(error is CancellationError) {
                    CallManager.record("callkit.answer.failed", code: (error as NSError).code)
                }
                await finishDirect(id, reason: "failed")
            }
        }
    }

    func connectDirect(_ call: CAPPluginCall, id: String, url: String, token: String, muted: Bool, deafened: Bool) async {
        guard let server = call.getString("serverUrl"), let instance = call.getString("instanceId") else {
            return call.reject("Missing call owner")
        }
        if let from = call.getString("adoptFrom") {
            // Foreground gates the initial offer. A page already authorized by the
            // server can finish adopting even if the screen has just locked again.
            guard let room, room.connectionState == .connected || room.connectionState == .reconnecting,
                  direct.adopt(id: id, server: server, from: from, instance: instance) else {
                return call.reject("Call no longer available")
            }
            CallManager.shared.adopted(id)
            call.resolve(["connected": true])
            return
        }
        let previous = direct.owner
        guard let owner = DirectOwner(id: id, server: server, instance: instance, caller: call.getBool("isCaller") ?? false,
                                      endKey: call.getString("endKey") ?? previous?.endKey,
                                      interval: call.getInt("keepAliveMs") ?? previous?.interval,
                                      groupId: call.getString("groupId"), rejoinKey: call.getString("rejoinKey") ?? previous?.rejoinKey),
              direct.claim(owner) else { return call.reject("Call owner changed") }
        let generation = direct.generation
        do {
            direct.startHeartbeat(video: false, pulse: CallTransport.keepAlive)
            try CallManager.shared.startDirectCall(id, name: call.getString("peerName") ?? "mqvi",
                                                   peer: call.getString("peerId"), server: server,
                                                   scope: call.getString("accountId").map(P2PCallPlugin.accountScope),
                                                   video: call.getBool("video") ?? false, muted: muted)
            try await joinDirect(owner, url: url, token: token, muted: muted, deafened: deafened)
            if previous == nil { CallManager.shared.directConnected(id) }
            call.resolve(["connected": true])
        } catch {
            if direct.generation == generation && direct.owner?.id == id && room?.connectionState != .connected {
                await finishDirect(id, reason: "failed")
            }
            call.reject("Call connection failed")
        }
    }

    // No new CallKit transaction. The same participant follows a replacement room
    // even while the page and its socket are suspended.
    func recoverRoom(_ owner: DirectOwner, video: Bool, front: Bool) async {
        let generation = direct.generation
        for delay in [100, 500, 1500] {
            do {
                try await Task.sleep(nanoseconds: UInt64(delay) * 1_000_000)
                guard direct.generation == generation, room == nil else { return }
                let (url, token) = try await CallTransport.rejoin(owner)
                guard direct.generation == generation, room == nil else { return }
                try await joinDirect(owner, url: url, token: token, muted: !mic.wanted, deafened: isDeafened)
                guard direct.generation == generation else { return }
                if video, let camera = cameras.state["generation"] as? Int {
                    try? await cameras.change(generation: camera, enabled: true, flip: false, front: front)
                }
                if direct.generation == generation && owner.awaitingPage { offerDirectCall() }
                return
            } catch CallTransport.RoomCheck.ended {
                if direct.generation == generation {
                    await finishDirect(owner.id, reason: Self.movedReason, moved: true)
                }
                return
            } catch {
                if direct.generation != generation || Task.isCancelled { return }
            }
        }
        if direct.generation == generation && room == nil { await finishDirect(owner.id, reason: "failed") }
    }

    func joinDirect(_ owner: DirectOwner, url: String, token: String, muted: Bool, deafened: Bool) async throws {
        playback.leaveRoom()
        moves.clear()
        channelActivity = nil
        moveKey = nil
        callKitFallback?.cancel()
        callKitFallback = nil
        AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = false
        // Activation can precede the HTTP grant. Gate the engine, never activate the session ourselves.
        try AudioManager.shared.setEngineAvailability(CallManager.shared.directAudioId == owner.id ? .default : .none)
        try await join(url: url, token: token, isMuted: muted, isDeafened: deafened,
                       e2eePassphrase: nil, directID: owner.id)
    }

    /// The nearest CallKit has to a call that goes on, on another device.
    static let movedReason = "answeredElsewhere"

    /// moved: the call goes on, on another device of the user. The page then does not hang it up.
    func finishDirect(_ id: String, reason: String?, report: Bool = true, moved: Bool = false) async {
        guard direct.pending == id || direct.owner?.id == id else { return }
        let owner = direct.end(id)
        if let reason, CallManager.shared.holds(callId: id) {
            CallManager.shared.endCall(callId: id, reason: reason)
        }
        directEvent(moved ? "moved" : "ended", id)
        guard let owner else { return }
        if report, let key = owner.endKey { CallTransport.hangup(id: id, key: key, server: owner.server) }
        joinGeneration += 1
        let old = room
        room = nil
        detachRoomMedia()
        giveEngineBackToSDK()
        await old?.disconnect()
    }
}

extension NativeVoicePlugin {
    @MainActor func groupRoom(_ owner: DirectOwner) -> String? {
        guard owner.groupId != nil, let key = owner.rejoinKey, direct.owner?.rejoinKey == key,
              room?.connectionState == .connected
        else { return nil }
        return room?.name
    }

    @MainActor func groupRoomChanged(_ owner: DirectOwner, roomName: String, check: CallTransport.RoomCheck) async {
        guard groupRoom(owner) == roomName, let old = room, let current = direct.owner else { return }
        if check == .ended { return await finishDirect(owner.id, reason: Self.movedReason, report: false, moved: true) }
        let video = cameras.isSending
        let front = cameras.state["front"] as? Bool ?? true
        let generation = direct.generation
        room = nil
        detachRoomMedia()
        await old.disconnect()
        guard generation == direct.generation else { return }
        await recoverRoom(current, video: video, front: front)
    }

    /// The server refused this call's key. A late refusal of keys the call no longer has here is not about it.
    @MainActor func callMovedAway(_ owner: DirectOwner) async {
        guard let current = direct.owner, current.id == owner.id, current.endKey == owner.endKey else { return }
        await finishDirect(owner.id, reason: Self.movedReason, report: false, moved: true)
    }

    @MainActor func endDirectSession() async {
        playback = RoomPlayback()
        CallManager.shared.dismissDirectCalls()
        if let id = direct.callID { await finishDirect(id, reason: nil) }
    }

    @objc func adoptableCall(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let server = call.getString("server") else { return call.resolve([:]) }
            if let instance = call.getString("instanceId"),
               let orphan = self.direct.orphanedDrop(server: server, instance: instance) {
                await self.finishDirect(orphan, reason: "failed")
                return call.resolve([:])
            }
            guard let owner = self.adoptableOwner, server == owner.server, let room = self.room
            else { return call.resolve([:]) }
            // On the lock screen only audio starts. The foreground camera controller
            // consumes the requested video state and checks permission before capture.
            call.resolve([
                "callId": owner.id, "instanceId": owner.instance, "isCaller": owner.caller,
                "groupId": owner.groupId ?? "",
                "state": room.connectionState == .connected ? "connected" : "reconnecting",
                "micEnabled": self.mic.wanted, "deafened": self.isDeafened, "volume": 100,
                "videoEnabled": self.direct.pendingVideo || self.cameras.isSending,
                "facing": self.cameras.state["front"] as? Bool == false ? "back" : "front",
                "remoteVideo": room.remoteParticipants.values.contains { $0.isCameraEnabled() },
                "inCallKit": CallManager.shared.holds(callId: owner.id)
            ])
        }
    }

    @objc func discardOrphanedCall(_ call: CAPPluginCall) {
        Task { @MainActor in
            if let owner = self.direct.owner, owner.id == call.getString("callId"),
               owner.instance == call.getString("instanceId") {
                await self.finishDirect(owner.id, reason: "local")
            }
            call.resolve()
        }
    }
}
