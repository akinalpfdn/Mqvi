import Foundation
import PushKit
import CallKit
import AVFoundation
import OSLog

/// Bridges PushKit VoIP pushes + CallKit to the JS layer. Owned as a singleton and
/// started from AppDelegate.didFinishLaunching so the VoIP delegate is ready for a
/// cold-launch incoming-call push (iOS terminates the app if a VoIP push isn't
/// reported to CallKit before the push handler returns).
///
/// Events (voip token, call answered, call ended) are buffered until the Capacitor
/// plugin attaches as the listener — on a cold launch the push/token arrive before
/// the WebView and JS load.
protocol CallManagerListener: AnyObject {
    func onRedial()
    func onMediaReportsReady(_ data: [String: Any])
    func onVoipToken(_ token: String)
    func onCallAnswered(callId: String)
    func onCallEnded(callId: String)
    /// The system call screen's mute button was toggled.
    func onCallMuted(callId: String, muted: Bool)
    /// CallKit accepted the incoming call and is ringing it. The app must not ring on top.
    func onCallReported(callId: String)
}

final class CallManager: NSObject {
    static let shared = CallManager()

    @MainActor static func record(_ event: String, code: Int = 0) {
        guard CallTransport.binding?.accountScope != nil else {
            shared.listener?.onMediaReportsReady(["event": event, "code": code])
            return
        }
        PendingMediaReports().append(event: event, code: code)
        shared.listener?.onMediaReportsReady([:])
    }

    // PushKit, CXProvider and the native room owner all run on the main queue.
    var onDirectAnswer: ((RingAction) -> Void)?
    var onDirectAudio: ((String, Bool) -> Void)?
    private var rings: [UUID: RingAction] = [:]
    private(set) var directId: String?
    private(set) var directAudioId: String?
    private var outgoingId: String?
    private(set) var awaitingPage: String?

    func adopted(_ id: String) {
        if awaitingPage == id { awaitingPage = nil }
    }

    func muted(_ id: String) -> Bool? {
        UUID(uuidString: id).flatMap { mutedState[$0] }
    }

    /// A call ended on the system call screen, for the native media to stop without the page.
    var onEndedBySystem: ((String) -> Void)?
    /// A provider reset also ends native calls not represented by an incoming CallKit entry.
    var onProviderReset: (() -> Void)?
    /// Muted or unmuted on the system call screen: the page may be suspended, the microphone not.
    var onMutedBySystem: ((String, Bool) -> Void)?

    /// The channel voice call shown to CallKit (NativeVoicePlugin), so iOS keeps the app running in the
    /// background as it does a call, with nothing playing or recording (measured 2026-12-11: alone and
    /// muted, the app was suspended 20 s after leaving the screen and dropped from voice). One call group
    /// at a time: a DM ringing meanwhile offers End & Accept, and answering it ends this call first.
    /// Main thread only.
    private(set) var channelCall: UUID?
    /// Ended on the system call screen (lock screen, an incoming call's End & Accept, a provider reset).
    var onChannelCallEndedBySystem: (() -> Void)?
    /// Muted or unmuted on the system call screen.
    var onChannelCallMutedBySystem: ((Bool) -> Void)?
    /// The call's audio session was activated (true) or deactivated (false) by the system.
    var onChannelCallAudio: ((Bool) -> Void)?
    /// The start was refused: the call runs without CallKit, as before.
    var onChannelCallRefused: (() -> Void)?
    /// LiveKit can still own channel audio after CallKit refused its UUID.
    var roomOwnsAudio: (() -> Bool)?
    private var channelCallMuted = false
    /// The channel call whose audio session the system activated; its deactivation may come after it ended.
    private var channelAudioCall: UUID?
    var channelAudioActive: Bool { channelCall != nil && channelAudioCall == channelCall }

    weak var listener: CallManagerListener? {
        didSet { flushBuffer() }
    }

    private var voipRegistry: PKPushRegistry?
    private let pushLog = Logger(subsystem: Bundle.main.bundleIdentifier ?? "mqvi", category: "CallKit")
    private let provider: CXProvider
    private let callController = CXCallController()
    private var calls: [UUID: String] = [:] // CallKit UUID -> our call_id
    /// Mute as CallKit shows it, so the app echoing a CallKit toggle does not send it back.
    private var mutedState: [UUID: Bool] = [:]
    /// Mute actions the app requested. Their perform is our own echo, and a stale one would
    /// briefly undo a newer toggle if it reached the app.
    private var ownMuteActions: Set<UUID> = []
    /// Calls the app asked CallKit to end, so the end action's echo is not reported back as the user's.
    private var endingInApp: Set<UUID> = []

    private var bufferedToken: String?
    private var bufferedAnswered: [String] = []
    private var bufferedEnded: [String] = []
    private var bufferedMuted: [(String, Bool)] = []
    private var bufferedReported: [String] = []

    override init() {
        let config = CXProviderConfiguration()
        config.supportsVideo = true
        config.maximumCallsPerCallGroup = 1
        // One call at a time: nothing can be held, so a DM call ringing during channel voice offers End &
        // Accept and Decline, never Hold & Accept (which answered nothing from the banner, 2026-12-12).
        // Declining leaves the channel call as it is; answering a DM ends channel voice anyway.
        config.maximumCallGroups = 1
        config.supportedHandleTypes = [.generic]
        config.includesCallsInRecents = true
        provider = CXProvider(configuration: config)
        super.init()
        provider.setDelegate(self, queue: nil)
    }

    /// Category and mode only: for a CallKit call the system activates the session (didActivate).
    func configureAudioSessionForCall() {
        let session = AVAudioSession.sharedInstance()
        do {
            try VoiceAudioConfiguration.configure(session)
            try session.setPreferredIOBufferDuration(0.005)
        } catch {
            DispatchQueue.main.async { Self.record("callkit.audio.failed", code: (error as NSError).code) }
            print("[callkit] audio session configuration failed: \(error.localizedDescription)")
        }
    }

    /// Register for VoIP pushes. Call from AppDelegate.didFinishLaunching.
    func start() {
        let registry = PKPushRegistry(queue: .main)
        registry.delegate = self
        registry.desiredPushTypes = [.voIP]
        voipRegistry = registry
    }

    func currentVoipToken() -> String? {
        voipRegistry?.pushToken(for: .voIP)?.map { String(format: "%02x", $0) }.joined() ?? bufferedToken
    }

    /// Dismiss the CallKit call from the app side. "local" is this user hanging up or declining
    /// in the app, which the call history records as theirs; anything else is reported with its reason.
    func endCall(callId: String, reason: String) {
        guard let uuid = UUID(uuidString: callId) else { return }
        guard reason == "local" else {
            report(uuid, endedWith: Self.endedReason(reason))
            return
        }
        // Already gone from CallKit (the user ended it there): nothing left to end.
        guard calls[uuid] != nil else { return }
        endingInApp.insert(uuid)
        callController.request(CXTransaction(action: CXEndCallAction(call: uuid))) { [weak self] error in
            guard let self, let error else { return }
            print("[callkit] end call failed: \(error.localizedDescription)")
            DispatchQueue.main.async {
                guard self.endingInApp.remove(uuid) != nil else { return }
                Self.record("callkit.end.failed", code: (error as NSError).code)
                self.report(uuid, endedWith: .remoteEnded)
            }
        }
    }

    /// Logout dismisses only this device's calls, never declines a ringing call for the other devices.
    func dismissDirectCalls() {
        for uuid in Array(calls.keys) { report(uuid, endedWith: .remoteEnded) }
        bufferedAnswered.removeAll()
        bufferedEnded.removeAll()
        bufferedMuted.removeAll()
        bufferedReported.removeAll()
    }

    private func report(_ uuid: UUID, endedWith reason: CXCallEndedReason) {
        provider.reportCall(with: uuid, endedAt: Date(), reason: reason)
        forgetCall(uuid)
    }

    private func forgetCall(_ uuid: UUID) {
        let callId = calls.removeValue(forKey: uuid)
        mutedState.removeValue(forKey: uuid)
        rings.removeValue(forKey: uuid)
        if let callId {
            adopted(callId)
            if directId == callId { directId = nil }
            if outgoingId == callId { outgoingId = nil }
            if directAudioId == callId { directAudioId = nil }
        }
    }

    private static func endedReason(_ reason: String) -> CXCallEndedReason {
        switch reason {
        case "unanswered": return .unanswered
        case "answeredElsewhere": return .answeredElsewhere
        case "declinedElsewhere": return .declinedElsewhere
        case "failed": return .failed
        default: return .remoteEnded
        }
    }

    func holds(callId: String) -> Bool {
        guard let uuid = UUID(uuidString: callId) else { return false }
        return calls[uuid] != nil
    }

    /// Mirrors an in-app mute onto a call CallKit is showing.
    func setMuted(callId: String, muted: Bool) {
        guard let uuid = UUID(uuidString: callId), calls[uuid] != nil else { return }
        guard mutedState[uuid, default: false] != muted else { return }
        mutedState[uuid] = muted
        let action = CXSetMutedCallAction(call: uuid, muted: muted)
        ownMuteActions.insert(action.uuid)
        callController.request(CXTransaction(action: action)) { [weak self] error in
            if let error {
                DispatchQueue.main.async {
                    guard self?.ownMuteActions.remove(action.uuid) != nil else { return }
                    Self.record("callkit.mute.failed", code: (error as NSError).code)
                }
                print("[callkit] set muted failed: \(error.localizedDescription)")
            }
        }
    }

    @MainActor func requestRedial(handle: String, video: Bool?) {
        guard calls.isEmpty, channelCall == nil, directId == nil else { return }
        if CallRecents.shared.enqueue(handle: handle, video: video, now: ProcessInfo.processInfo.systemUptime) {
            listener?.onRedial()
        }
    }

    /// Calls answered by the system already have a UUID and an audio session.
    @MainActor func startDirectCall(_ id: String, name: String, peer: String?, server: String,
                                    scope: String?, video: Bool, muted: Bool) throws {
        guard let uuid = UUID(uuidString: id), directId == nil || directId == id else {
            throw CancellationError()
        }
        if directId == id { return }
        directId = id
        configureAudioSessionForCall()
        if calls[uuid] == id {
            // The page accepted before the system UI. Consume the system answer locally.
            rings.removeValue(forKey: uuid)
            callController.request(CXTransaction(action: CXAnswerCallAction(call: uuid))) { [weak self] error in
                if let error {
                    DispatchQueue.main.async {
                        guard let self, self.directId == id else { return }
                        Self.record("callkit.answer.failed", code: (error as NSError).code)
                        self.startFailed(id, uuid)
                    }
                }
            }
            return
        }
        calls[uuid] = id
        outgoingId = id
        let handle = CallRecents.shared.handle(peer: peer, server: server, scope: scope, video: video)
        let start = CXStartCallAction(call: uuid, handle: CXHandle(type: .generic, value: handle))
        start.isVideo = video
        callController.request(CXTransaction(action: start)) { [weak self] error in
            DispatchQueue.main.async {
                guard let self, self.directId == id else { return }
                if let error {
                    Self.record("callkit.start.failed", code: (error as NSError).code)
                    self.startFailed(id, uuid)
                    return
                }
                let update = CXCallUpdate()
                update.localizedCallerName = name
                update.hasVideo = video
                update.supportsHolding = false
                update.supportsGrouping = false
                update.supportsUngrouping = false
                update.supportsDTMF = false
                self.provider.reportCall(with: uuid, updated: update)
                self.setMuted(callId: id, muted: muted)
            }
        }
    }

    private func startFailed(_ id: String, _ uuid: UUID) {
        guard directId == id else { return }
        report(uuid, endedWith: .failed)
        onEndedBySystem?(id)
    }

    func directConnected(_ id: String) {
        if outgoingId == id, let uuid = UUID(uuidString: id) {
            provider.reportOutgoingCall(with: uuid, connectedAt: Date())
        }
    }

    // MARK: - Channel voice

    /// Starts the channel call, or renames the one running (a move or a channel switch).
    func startOrRenameChannelCall(name: String, muted: Bool) {
        if let uuid = channelCall {
            let update = CXCallUpdate()
            update.localizedCallerName = name
            update.remoteHandle = CXHandle(type: .generic, value: name)
            provider.reportCall(with: uuid, updated: update)
            setChannelCallMuted(muted)
            return
        }
        let uuid = UUID()
        channelCall = uuid
        channelCallMuted = false
        configureAudioSessionForCall()
        let start = CXStartCallAction(call: uuid, handle: CXHandle(type: .generic, value: name))
        start.isVideo = false
        start.contactIdentifier = name
        // The start alone: a mute in the same transaction was refused (requestTransaction error 4,
        // measured 2026-12-11); it follows once the call exists.
        callController.request(CXTransaction(action: start)) { [weak self] error in
            DispatchQueue.main.async {
                guard let self, self.channelCall == uuid else { return }
                if let error {
                    print("[callkit] channel call not started: \(error.localizedDescription)")
                    Self.record("callkit.channel_start.failed", code: (error as NSError).code)
                    self.channelCall = nil
                    self.onChannelCallRefused?()
                    return
                }
                let update = CXCallUpdate()
                update.localizedCallerName = name
                update.remoteHandle = CXHandle(type: .generic, value: name)
                update.hasVideo = false
                // Holding is not implemented (see reportIncomingCall).
                update.supportsHolding = false
                update.supportsGrouping = false
                update.supportsUngrouping = false
                update.supportsDTMF = false
                self.provider.reportCall(with: uuid, updated: update)
                self.provider.reportOutgoingCall(with: uuid, startedConnectingAt: nil)
                self.provider.reportOutgoingCall(with: uuid, connectedAt: nil)
                self.setChannelCallMuted(muted)
            }
        }
    }

    /// The app left the channel: CallKit ends the call without reporting it back.
    func endChannelCall() {
        guard let uuid = channelCall else { return }
        channelCall = nil
        endingInApp.insert(uuid)
        callController.request(CXTransaction(action: CXEndCallAction(call: uuid))) { [weak self] error in
            guard let error else { return }
            print("[callkit] channel call end failed: \(error.localizedDescription)")
            DispatchQueue.main.async {
                guard let self, self.endingInApp.remove(uuid) != nil else { return }
                Self.record("callkit.channel_end.failed", code: (error as NSError).code)
                self.provider.reportCall(with: uuid, endedAt: Date(), reason: .remoteEnded)
            }
        }
    }

    /// Mirrors the app's mic switch onto the channel call.
    func setChannelCallMuted(_ muted: Bool) {
        guard let uuid = channelCall, channelCallMuted != muted else { return }
        channelCallMuted = muted
        let action = CXSetMutedCallAction(call: uuid, muted: muted)
        ownMuteActions.insert(action.uuid)
        callController.request(CXTransaction(action: action)) { [weak self] error in
            if let error {
                DispatchQueue.main.async {
                    guard self?.ownMuteActions.remove(action.uuid) != nil else { return }
                    Self.record("callkit.channel_mute.failed", code: (error as NSError).code)
                }
                print("[callkit] channel call mute failed: \(error.localizedDescription)")
            }
        }
    }

    private func reportIncomingCall(callId: String, callerName: String, callerId: String?,
                                    hasVideo: Bool, completion: @escaping () -> Void) {
        let uuid = UUID(uuidString: callId) ?? UUID()
        calls[uuid] = callId
        // Ringing alone must not reset an active call's receiver or headset.
        if channelCall == nil && directId == nil && roomOwnsAudio?() != true {
            configureAudioSessionForCall()
        }
        let update = CXCallUpdate()
        let binding = rings[uuid]?.binding
        let handle = MainActor.assumeIsolated {
            CallRecents.shared.handle(peer: callerId, server: binding?.server ?? "",
                                      scope: binding?.accountScope, video: hasVideo)
        }
        update.remoteHandle = CXHandle(type: .generic, value: handle)
        update.localizedCallerName = callerName
        update.hasVideo = hasVideo
        // Holding is not implemented: an unhandled hold action times out and CallKit may end the
        // call, so the button must not be offered at all.
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        provider.reportNewIncomingCall(with: uuid, update: update) { [weak self] error in
            DispatchQueue.main.async {
                defer { completion() }
                // The provider may have reset while reporting. Do not resurrect its JS state.
                guard let self, self.calls[uuid] == callId else { return }
                if let error {
                    self.pushLog.error("Incoming call refused, code \((error as NSError).code, privacy: .public)")
                    // Filtered (Focus, block list) or refused: nothing rings, so the call is forgotten. A
                    // second report of a call already ringing leaves that call alone.
                    if (error as? CXErrorCodeIncomingCallError)?.code != .callUUIDAlreadyExists {
                        Self.record("callkit.incoming.refused", code: (error as NSError).code)
                        self.forgetCall(uuid)
                    }
                } else {
                    self.pushLog.notice("Incoming call accepted by CallKit")
                    self.notifyReported(callId: callId)
                }
            }
        }
    }

    private func notifyReported(callId: String) {
        if let listener = listener {
            listener.onCallReported(callId: callId)
        } else {
            bufferedReported.append(callId)
        }
    }

    private func flushBuffer() {
        guard let listener = listener else { return }
        if let token = bufferedToken { listener.onVoipToken(token) }
        bufferedAnswered.forEach { listener.onCallAnswered(callId: $0) }
        bufferedEnded.forEach { listener.onCallEnded(callId: $0) }
        bufferedMuted.forEach { listener.onCallMuted(callId: $0.0, muted: $0.1) }
        bufferedReported.forEach { listener.onCallReported(callId: $0) }
        bufferedReported.removeAll()
        bufferedAnswered.removeAll()
        bufferedEnded.removeAll()
        bufferedMuted.removeAll()
    }
}

extension CallManager: PKPushRegistryDelegate {
    func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        guard type == .voIP else { return }
        pushLog.notice("VoIP token received")
        let token = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
        bufferedToken = token
        listener?.onVoipToken(token)
    }

    func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
        pushLog.notice("VoIP push received")
        let dict = payload.dictionaryPayload
        let callId = dict["call_id"] as? String ?? UUID().uuidString

        // A "cancel" push: the call was hung up / declined / timed out before it was
        // answered — dismiss the CallKit UI instead of ringing.
        let isCancel = (dict["cancel"] as? Bool == true) || ((dict["cancel"] as? NSNumber)?.boolValue == true)
        if isCancel {
            cancelIncomingCall(callId: callId, completion: completion)
            return
        }

        if let uuid = UUID(uuidString: callId), calls[uuid] == nil {
            rings[uuid] = RingAction(payload: dict, binding: MainActor.assumeIsolated { CallTransport.binding })
        }
        let groupName = UUID(uuidString: callId).flatMap { rings[$0]?.groupPeer }.flatMap {
            UserDefaults.standard.dictionary(forKey: "mqvi.voip.groups")?[$0] as? String
        }
        let callerName = groupName ?? dict["caller_name"] as? String ?? "Incoming call"
        let hasVideo = (dict["call_type"] as? String) == "video"
        // iOS 13+: must report to CallKit before completion() returns, or the app is
        // terminated and future VoIP pushes are throttled.
        let peer = dict["type"] as? String == "group_call"
            ? UUID(uuidString: callId).flatMap { rings[$0]?.groupPeer }
            : dict["caller_id"] as? String
        reportIncomingCall(callId: callId, callerName: callerName, callerId: peer,
                           hasVideo: hasVideo, completion: completion)
    }

    /// Handle a "cancel" VoIP push: the call was answered, declined, or timed out elsewhere.
    ///
    /// The server never sends this to the device that acted, so it can never arrive for a call
    /// this device is in. That matters, because every branch here MUST end with CallKit having
    /// been told about the call: since iOS 13 a VoIP push whose handler completes without a
    /// reportNewIncomingCall gets the app killed and its VoIP delivery revoked. If the call was
    /// never reported in this process (the app was killed between the two pushes), report it and
    /// end it immediately.
    private func cancelIncomingCall(callId: String, completion: @escaping () -> Void) {
        let uuid = UUID(uuidString: callId) ?? UUID()
        if calls[uuid] != nil {
            if directId == callId { onEndedBySystem?(callId) }
            provider.reportCall(with: uuid, endedAt: Date(), reason: .remoteEnded)
            forgetCall(uuid)
            completion()
            return
        }
        calls[uuid] = callId
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: "")
        provider.reportNewIncomingCall(with: uuid, update: update) { [weak self] error in
            DispatchQueue.main.async {
                defer { completion() }
                guard let self, self.calls[uuid] == callId else { return }
                if let error, (error as? CXErrorCodeIncomingCallError)?.code != .callUUIDAlreadyExists {
                    Self.record("callkit.cancel.refused", code: (error as NSError).code)
                }
                self.provider.reportCall(with: uuid, endedAt: Date(), reason: .remoteEnded)
                self.forgetCall(uuid)
            }
        }
    }

    func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        guard type == .voIP else { return }
        pushLog.warning("VoIP token invalidated")
        DispatchQueue.main.async { Self.record("callkit.token.invalidated") }
        bufferedToken = nil
        listener?.onVoipToken("")
    }
}

extension CallManager: CXProviderDelegate {
    func providerDidReset(_ provider: CXProvider) {
        let ended = Set(calls.values)
        calls.removeAll()
        rings.removeAll()
        directId = nil
        directAudioId = nil
        outgoingId = nil
        awaitingPage = nil
        mutedState.removeAll()
        endingInApp.removeAll()
        ownMuteActions.removeAll()
        // A cold-launch answer buffered before the reset must never start media afterwards.
        bufferedAnswered.removeAll()
        bufferedMuted.removeAll()
        bufferedReported.removeAll()
        onProviderReset?()
        if channelCall != nil {
            channelCall = nil
            onChannelCallEndedBySystem?()
        }
        channelAudioCall = nil
        for callId in ended {
            onEndedBySystem?(callId)
            if let listener {
                listener.onCallEnded(callId: callId)
            } else {
                bufferedEnded.append(callId)
            }
        }
    }

    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        if action.callUUID != channelCall {
            guard let id = calls[action.callUUID], id == outgoingId else { action.fail(); return }
            provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: Date())
        }
        configureAudioSessionForCall()
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        guard let callId = calls[action.callUUID] else { action.fail(); return }
        if directId == callId { action.fulfill(); return }
        configureAudioSessionForCall()
        directId = callId
        if let ring = rings.removeValue(forKey: action.callUUID), let onDirectAnswer {
            // The WS accept may reach the page before the notification response.
            awaitingPage = callId
            onDirectAnswer(ring)
        } else if let listener {
            listener.onCallAnswered(callId: callId)
        } else {
            bufferedAnswered.append(callId)
        }
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        if endingInApp.contains(action.callUUID), calls[action.callUUID] == nil {
            // The app ended its channel call.
            endingInApp.remove(action.callUUID)
        } else if action.callUUID == channelCall {
            channelCall = nil
            onChannelCallEndedBySystem?()
        } else if endingInApp.remove(action.callUUID) != nil {
            forgetCall(action.callUUID)
        } else if let callId = calls[action.callUUID] {
            if let ring = rings.removeValue(forKey: action.callUUID) {
                MainActor.assumeIsolated { CallTransport.decline(ring) }
            }
            onEndedBySystem?(callId)
            if let listener = listener {
                listener.onCallEnded(callId: callId)
            } else {
                bufferedEnded.append(callId)
            }
            forgetCall(action.callUUID)
        }
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        if ownMuteActions.remove(action.uuid) != nil {
            action.fulfill()
            return
        }
        if action.callUUID == channelCall {
            channelCallMuted = action.isMuted
            onChannelCallMutedBySystem?(action.isMuted)
            action.fulfill()
            return
        }
        mutedState[action.callUUID] = action.isMuted
        if let callId = calls[action.callUUID] {
            onMutedBySystem?(callId, action.isMuted)
            if let listener = listener {
                listener.onCallMuted(callId: callId, muted: action.isMuted)
            } else {
                bufferedMuted.append((callId, action.isMuted))
            }
        }
        action.fulfill()
    }

    // Answering a DM ends the channel call first (End & Accept), so a session activated while a channel
    // call runs and no DM call is answered is the channel call's.
    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        #if DEBUG
        print("[callkit] session activated: channelCall=\(channelCall != nil) dmCalls=\(calls.count)")
        #endif
        if let directId {
            directAudioId = directId
            channelAudioCall = nil
            onDirectAudio?(directId, true)
        } else if let channelCall {
            channelAudioCall = channelCall
            onChannelCallAudio?(true)
            return
        }
    }

    // The deactivation of an ended channel call's session reaches no engine: the app gave it back when the
    // call ended, and a channel call started since owns it now (deactivating it then left a quick rejoin
    // silent).
    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        #if DEBUG
        print("[callkit] session deactivated: channelAudioCall=\(channelAudioCall != nil) current=\(channelAudioCall == channelCall) dmCalls=\(calls.count)")
        #endif
        if let ended = channelAudioCall {
            channelAudioCall = nil
            if ended == channelCall { onChannelCallAudio?(false) }
            return
        }
        if let id = directAudioId {
            directAudioId = nil
            if id == directId { onDirectAudio?(id, false) }
        }
    }
}
