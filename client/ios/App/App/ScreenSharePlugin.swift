import Foundation
import Capacitor
import Combine
import LiveKit
import ReplayKit

/// Scales the frames of one share. Called on the capturer's own queue, one frame at a time.
private final class ShareSizeProcessor: NSObject, VideoProcessor, @unchecked Sendable {
    private let scaler: ShareScaler

    init(shortSide: Int) { scaler = ShareScaler(shortSide: shortSide) }

    func process(frame: VideoFrame) -> VideoFrame? {
        guard let input = (frame.buffer as? CVPixelVideoBuffer)?.pixelBuffer,
              let output = scaler.scale(input) else { return frame }
        return VideoFrame(dimensions: Dimensions(width: Int32(CVPixelBufferGetWidth(output)),
                                                 height: Int32(CVPixelBufferGetHeight(output))),
                          rotation: frame.rotation, timeStampNs: frame.timeStampNs,
                          buffer: CVPixelVideoBuffer(pixelBuffer: output))
    }
}

/// Capacitor plugin for iOS native screen share via ReplayKit + LiveKit Swift SDK.
///
/// Flow:
/// 1. JS calls start({url, token}) — plugin connects the share's own LiveKit room (`{id}_ss`)
/// 2. The system broadcast picker is presented; the broadcast extension captures the screen
/// 3. When the broadcast starts, this plugin publishes it in the share room; only then does start resolve
/// 4. JS calls stop(), or the broadcast stops from Control Center — the share ends and the room disconnects
///
/// The broadcast's lifecycle is this plugin's alone. The SDK would publish a starting broadcast in every
/// room of the process — the voice room too (measured 2026-12-13: two screen shares, one in the call) —
/// and does nothing when it stops, so the page kept showing the share live. Both are handled here.
///
/// A share in a DM or group call ({callId}) ends with the call's own connection: the page may be asleep
/// behind the app being shared when the call ends. A broadcast with no call to go to is ended.
@objc(ScreenSharePlugin)
public class ScreenSharePlugin: CAPPlugin, CAPBridgedPlugin, RoomDelegate {
    public let identifier = "ScreenSharePlugin"
    public let jsName = "ScreenShare"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isActive", returnType: CAPPluginReturnPromise)
    ]

    private static let framesPerSecond = 30
    /// How long after the picker closes a broadcast may still start: past it, the picker was dismissed.
    private static let pickerDismissGrace: UInt64 = 5_000_000_000
    /// How long a start waits for the broadcast a stop ended to report it stopped.
    private static let broadcastStopTimeout = 3

    /// Main actor only.
    private var room: Room?
    /// Main actor only. The call the current share belongs to and its connection; nil in a channel.
    private var shareCallId: String?
    private weak var callRoom: Room?
    /// Main actor only. Held here: the SDK's track keeps only a weak reference to its processor.
    private var sizeProcessor: ShareSizeProcessor?
    private var isScreenSharing = false
    /// Main actor only. The start waiting for the broadcast: the picker is up, or its broadcast has not
    /// started yet. It resolves once the share's track is published (measured 2026-12-13: resolving when
    /// the picker appeared showed the share live while nothing was shared).
    private var pendingStart: CAPPluginCall?
    /// Main actor only. Ends a pending start whose picker was dismissed (iOS reports no cancel).
    private var dismissCheck: Task<Void, Never>?
    /// Main actor only. A stop was asked of the broadcast and it has not stopped yet.
    private var isEndingBroadcast = false
    private var broadcastState: AnyCancellable?
    private var observers: [NSObjectProtocol] = []

    override public func load() {
        // Published here, in the share room, and nowhere else (see the type's note).
        BroadcastManager.shared.shouldPublishTrack = false
        broadcastState = BroadcastManager.shared.isBroadcastingPublisher
            .removeDuplicates()
            .sink { [weak self] broadcasting in
                Task { @MainActor [weak self] in self?.broadcastChanged(broadcasting) }
            }
        Task { @MainActor [weak self] in
            NativeVoicePlugin.shared.onRoomLeft = { [weak self] left in self?.callRoomLeft(left) }
        }
        // The picker covers the app; the app is active again when it closes, started or dismissed.
        observers.append(NotificationCenter.default.addObserver(
            forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in self?.appBecameActive() }
        })
    }

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    /// Start screen share: connect the share room and present the broadcast picker, or publish a broadcast
    /// already running. Resolves once the share is published.
    /// Expects: { url: string, token: string, shortSide: number, maxBitrate: number, callId?: string }
    @objc func start(_ call: CAPPluginCall) {
        guard let url = call.getString("url"),
              let token = call.getString("token"),
              let shortSide = call.getInt("shortSide"),
              let maxBitrate = call.getInt("maxBitrate") else {
            call.reject("url, token, shortSide and maxBitrate are required")
            return
        }

        let callId = call.getString("callId")

        Task { @MainActor in
            let callRoom = callId.flatMap { NativeVoicePlugin.shared.callRoom($0) }
            if callId != nil, callRoom == nil {
                // The page asks again (client/src/utils/phoneShare.ts).
                call.reject("The call is not connected", "CALL_NOT_READY")
                return
            }
            // A share this plugin still holds is replaced by this one, its broadcast with it: closing its
            // room closes the extension's socket, and the extension ends the broadcast (SDK LKSampleHandler).
            // Released before the new room is held, so a stop from here on finds the new one.
            let previous = self.room != nil ? self.releaseShare() : nil
            let room = Room(delegate: self)
            self.room = room
            self.shareCallId = callId
            self.callRoom = callRoom
            self.sizeProcessor = ShareSizeProcessor(shortSide: shortSide)
            if let previous { await self.close(previous) }
            // A broadcast asked to stop (by the release above, or a stop just before) still reports itself
            // running until the extension ends it: started now, the share would publish that broadcast and
            // lose it a moment later. It starts once that broadcast has stopped.
            if self.isEndingBroadcast {
                let stopped = await self.broadcastStopped(withinSeconds: Self.broadcastStopTimeout)
                guard self.room === room else {
                    call.reject("Screen share was stopped before it started", "CANCELLED")
                    return
                }
                guard stopped else {
                    self.room = nil
                    call.reject("The previous screen share did not stop")
                    return
                }
            }
            do {
                // Broadcast capture through the ReplayKit extension on every iOS. On iOS 27 the SDK would
                // otherwise capture in-process with ScreenCaptureKit instead (DECISIONS.md, 2026-12-12).
                let screen = UIScreen.main.nativeBounds.size
                let size = ShareScaler.size(width: Int(screen.width), height: Int(screen.height), shortSide: shortSide)
                let roomOptions = RoomOptions(
                    defaultScreenShareCaptureOptions: ScreenShareCaptureOptions(
                        dimensions: Dimensions(width: Int32(size.width), height: Int32(size.height)),
                        fps: Self.framesPerSecond,
                        appAudio: true,
                        useBroadcastExtension: true,
                        useScreenCaptureKit: false
                    ),
                    defaultVideoPublishOptions: VideoPublishOptions(
                        screenShareEncoding: VideoEncoding(maxBitrate: maxBitrate, maxFps: Self.framesPerSecond)
                    )
                )

                try await room.connect(url: url, token: token, roomOptions: roomOptions)
                // stop() during the connect disconnected this room and let it go.
                guard self.room === room else {
                    await room.disconnect()
                    call.reject("Screen share was stopped before it started", "CANCELLED")
                    return
                }

                self.pendingStart = call
                // Running (started from Control Center): published now. Otherwise this presents the picker
                // and returns; broadcastChanged publishes when the broadcast starts.
                try await room.localParticipant.setScreenShare(enabled: true)
            } catch {
                // Only this start's room: after a stop and a newer start, self.room is someone else's.
                guard self.room === room else {
                    if self.pendingStart === call { self.pendingStart = nil }
                    call.reject("Screen share was stopped before it started", "CANCELLED")
                    return
                }
                if self.pendingStart === call { self.pendingStart = nil }
                await self.endShare()
                call.reject("Failed to start screen share: \(error.localizedDescription)")
            }
        }
    }

    /// Stop screen share, end the broadcast, and disconnect the share room.
    @objc func stop(_ call: CAPPluginCall) {
        Task { @MainActor in
            await self.endShare()
            call.resolve(["stopped": true])
        }
    }

    /// Check if screen share is currently active.
    @objc func isActive(_ call: CAPPluginCall) {
        Task { @MainActor in
            var state: [String: Any] = ["active": self.isScreenSharing]
            if let callId = self.shareCallId { state["callId"] = callId }
            call.resolve(state)
        }
    }

    // RoomDelegate — the broadcast's track is on the wire: the waiting start resolves.
    public func room(_ room: Room, participant: LocalParticipant, didPublishTrack publication: LocalTrackPublication) {
        guard publication.source == .screenShareVideo else { return }
        Task { @MainActor [weak self] in
            guard let self, self.room === room else { return }
            (publication.track as? LocalVideoTrack)?.processor = self.sizeProcessor
            self.isScreenSharing = true
            self.dismissCheck?.cancel()
            self.pendingStart?.resolve(["started": true])
            self.pendingStart = nil
        }
    }

    // RoomDelegate — the share room dropped on its own (the server closed it, reconnects ran out).
    public func room(_ room: Room, didDisconnectWithError error: LiveKitError?) {
        Task { @MainActor [weak self] in
            // endShare lets the room go before disconnecting it, so only a drop gets here.
            guard let self, self.room === room else { return }
            let wasLive = self.isScreenSharing
            await self.endShare()
            if wasLive { self.notifyListeners("screenShareStopped", data: [:]) }
        }
    }

    /// The broadcast started or stopped, from the picker or from Control Center.
    @MainActor
    private func broadcastChanged(_ broadcasting: Bool) {
        if !broadcasting { isEndingBroadcast = false }
        if broadcasting {
            guard let room else {
                offerBroadcast()
                return
            }
            Task { @MainActor [weak self] in
                guard let self, self.room === room else { return }
                do {
                    try await room.localParticipant.setScreenShare(enabled: true)
                } catch {
                    print("[ScreenSharePlugin] broadcast not published: \(error.localizedDescription)")
                    await self.endShare()
                    self.notifyListeners("screenShareStopped", data: [:])
                }
            }
        } else if room != nil, isScreenSharing || pendingStart != nil {
            // Stopped from Control Center (or the extension ended): the share is over.
            Task { @MainActor [weak self] in
                guard let self else { return }
                let wasLive = self.isScreenSharing
                await self.endShare()
                if wasLive { self.notifyListeners("screenShareStopped", data: [:]) }
            }
        }
    }

    /// A broadcast nobody asked for: started from Control Center, or from a picker that outlived its call.
    /// In a channel or a call the page starts a share, and its start publishes this broadcast.
    @MainActor
    private func offerBroadcast() {
        if NativeVoicePlugin.shared.isInVoice {
            notifyListeners("screenShareStartedBySystem", data: [:])
        } else {
            isEndingBroadcast = true
            BroadcastManager.shared.requestStop()
        }
    }

    /// The call ended, dropped or moved to another room: its share, live or still starting, is over.
    @MainActor
    private func callRoomLeft(_ left: Room) {
        guard let callRoom, callRoom === left else { return }
        self.callRoom = nil
        guard room != nil else { return }
        let wasLive = isScreenSharing
        // Let go at once: a page or a picker acting next must not find the old share.
        let ended = releaseShare()
        if wasLive { notifyListeners("screenShareStopped", data: [:]) }
        if let ended { Task { @MainActor in await self.close(ended) } }
    }

    /// The app is active again: the picker closed, or the user is back from Control Center.
    @MainActor
    private func appBecameActive() {
        if room == nil, pendingStart == nil, !isEndingBroadcast, BroadcastManager.shared.isBroadcasting {
            // The page has not started one: told again, in case it slept through the first. It ignores a repeat.
            offerBroadcast()
            return
        }
        // A start still waiting with no broadcast within the grace: its picker was dismissed.
        guard let call = pendingStart, !BroadcastManager.shared.isBroadcasting else { return }
        dismissCheck?.cancel()
        dismissCheck = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: Self.pickerDismissGrace) // cancelled: the share was published
            guard let self, !Task.isCancelled, self.pendingStart === call,
                  !BroadcastManager.shared.isBroadcasting else { return }
            await self.endShare()
        }
    }

    /// Ends the share: a start still waiting is cancelled, the broadcast is asked to stop, and the share
    /// room is let go before it unpublishes.
    @MainActor
    private func endShare() async {
        if let room = releaseShare() { await close(room) }
    }

    /// The synchronous half of endShare: the share's state is let go at once, and its room returned to close.
    @MainActor
    private func releaseShare() -> Room? {
        dismissCheck?.cancel()
        dismissCheck = nil
        rejectPendingStart()
        if BroadcastManager.shared.isBroadcasting {
            isEndingBroadcast = true
            BroadcastManager.shared.requestStop()
        }
        let room = self.room
        self.room = nil
        shareCallId = nil
        callRoom = nil
        sizeProcessor = nil
        isScreenSharing = false
        return room
    }

    @MainActor
    private func close(_ room: Room) async {
        do {
            try await room.localParticipant.setScreenShare(enabled: false)
        } catch {
            print("[ScreenSharePlugin] Error disabling screen share: \(error)")
        }
        await room.disconnect()
    }

    /// Whether the running broadcast reports itself stopped within the timeout (at once when it is not running).
    @MainActor
    private func broadcastStopped(withinSeconds timeout: Int) async -> Bool {
        let stopped = BroadcastManager.shared.isBroadcastingPublisher
            .first { !$0 }
            .map { _ in true }
            .timeout(.seconds(timeout), scheduler: DispatchQueue.main)
            .replaceEmpty(with: false)
            .values
        for await value in stopped {
            return value
        }
        return false
    }

    @MainActor
    private func rejectPendingStart() {
        pendingStart?.reject("Screen share was stopped before it started", "CANCELLED")
        pendingStart = nil
    }
}
