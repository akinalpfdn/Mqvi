import Foundation
import Capacitor
import LiveKit
import ReplayKit

/// Capacitor plugin for iOS native screen share via ReplayKit + LiveKit Swift SDK.
///
/// Flow:
/// 1. JS calls start({url, token}) — plugin connects to LiveKit room natively
/// 2. Plugin enables screen share which triggers RPSystemBroadcastPickerView
/// 3. Broadcast extension captures frames → forwards to main app via App Groups
/// 4. LiveKit Swift SDK publishes screen share track to the room
/// 5. JS calls stop() — plugin disables screen share and disconnects
@objc(ScreenSharePlugin)
public class ScreenSharePlugin: CAPPlugin, CAPBridgedPlugin, RoomDelegate {
    public let identifier = "ScreenSharePlugin"
    public let jsName = "ScreenShare"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isActive", returnType: CAPPluginReturnPromise)
    ]

    private var room: Room?
    private var isScreenSharing = false

    /// Start screen share: connect to LiveKit room and enable screen share track.
    /// Expects: { url: string, token: string }
    @objc func start(_ call: CAPPluginCall) {
        guard let url = call.getString("url"),
              let token = call.getString("token") else {
            call.reject("url and token are required")
            return
        }

        Task { @MainActor in
            let room = Room(delegate: self)
            self.room = room
            do {
                // Broadcast capture through the ReplayKit extension on every iOS. On iOS 27 the SDK would
                // otherwise capture in-process with ScreenCaptureKit instead (DECISIONS.md, 2026-12-12).
                let roomOptions = RoomOptions(
                    defaultScreenShareCaptureOptions: ScreenShareCaptureOptions(
                        appAudio: true,
                        useBroadcastExtension: true,
                        useScreenCaptureKit: false
                    )
                )

                try await room.connect(url: url, token: token, roomOptions: roomOptions)
                // stop() during the connect disconnected this room and let it go.
                guard self.room === room else {
                    await room.disconnect()
                    call.reject("Screen share was stopped before it started", "CANCELLED")
                    return
                }

                // Enable screen share — this triggers the system broadcast picker
                try await room.localParticipant.setScreenShare(enabled: true)
                guard self.room === room else {
                    await room.disconnect()
                    call.reject("Screen share was stopped before it started", "CANCELLED")
                    return
                }
                self.isScreenSharing = true

                call.resolve(["started": true])
            } catch {
                // Only this start's room: after a stop and a newer start, self.room is someone else's.
                guard self.room === room else {
                    call.reject("Screen share was stopped before it started", "CANCELLED")
                    return
                }
                self.cleanup()
                call.reject("Failed to start screen share: \(error.localizedDescription)")
            }
        }
    }

    /// Stop screen share and disconnect from the LiveKit room.
    @objc func stop(_ call: CAPPluginCall) {
        Task { @MainActor in
            await stopScreenShare()
            call.resolve(["stopped": true])
        }
    }

    /// Check if screen share is currently active.
    @objc func isActive(_ call: CAPPluginCall) {
        call.resolve(["active": isScreenSharing])
    }

    // RoomDelegate — detect when screen share track is unpublished (e.g., user stops from Control Center)
    public func room(_ room: Room, participant: LocalParticipant, didUnpublishTrack publication: LocalTrackPublication) {
        guard publication.source == .screenShareVideo else { return }
        Task { @MainActor [weak self] in
            // Our own stop lets the room go before unpublishing, so only a share that ended elsewhere
            // gets here; an old room's late unpublish must not end a newer share.
            guard let self, self.room === room else { return }
            await self.stopScreenShare()
            self.notifyListeners("screenShareStopped", data: [:])
        }
    }

    private func stopScreenShare() async {
        guard let room = self.room else { return }
        // Let go first: the unpublish below reaches the delegate, which acts only on the room held.
        cleanup()

        do {
            try await room.localParticipant.setScreenShare(enabled: false)
        } catch {
            print("[ScreenSharePlugin] Error disabling screen share: \(error)")
        }

        await room.disconnect()
    }

    private func cleanup() {
        room = nil
        isScreenSharing = false
    }
}
