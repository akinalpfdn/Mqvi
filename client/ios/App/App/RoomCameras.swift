import AVFoundation
import LiveKit
import UIKit

/// The room owns publication and subscription. Views only follow the page's layout.
@MainActor
final class RoomCameras: NSObject, TrackDelegate {
    private weak var room: Room?
    private var generation = 0
    private var tracks: [String: VideoTrack] = [:]
    private let visibility = CameraVisibility()
    private var publishing: Task<Void, Error>?
    private(set) var hidden = Set<String>()
    private(set) var state: [String: Any] = [:]
    var onChange: (([String: Any]) -> Void)?
    var onPreviewFailed: (() -> Void)?
    private var own: OwnCamera<RoomCameras>?
    private var lent = false

    func attach(_ room: Room) {
        generation += 1
        self.room = room
        own = OwnCamera(device: self, lent: lent, show: { NativeShareVideo.preview.setTrack($0, for: "preview") },
                        previewLost: { [weak self] in self?.onPreviewFailed?() })
        visibility.onLost = { [weak self] in Task { await self?.turnOff() } }
        refresh(room)
    }

    func detach() {
        publishing?.cancel()
        publishing = nil
        visibility.detach()
        own?.leave()
        own = nil
        NativeShareVideo.preview.teardown()
        room = nil
        hidden.removeAll()
        for track in tracks.values { track.remove(delegate: self) }
        tracks.removeAll()
        NativeShareVideo.cameras.teardown()
        state = [:]
        onChange?(state)
    }

    func hide(_ ids: [String], generation: Int) -> Bool {
        guard let room, generation == self.generation else { return false }
        hidden = Set(ids)
        refresh(room)
        return true
    }

    private func allowed(_ local: LocalParticipant) -> Bool {
        let permissions = local.permissions
        return permissions.canPublish && (permissions.canPublishSources.isEmpty ||
            permissions.canPublishSources.contains(Track.Source.camera.rawValue))
    }

    private func publication(_ local: LocalParticipant) -> LocalTrackPublication? {
        local.trackPublications.values.first { $0.source == .camera } as? LocalTrackPublication
    }

    func updateVisibility(foreground: Bool, picture: Bool, unlocked: Bool) {
        guard let local = room?.localParticipant else { return }
        // An initial publish can be awaiting the server and have no publication to mute yet.
        if !unlocked || !allowed(local) || (!foreground && !picture) { publishing?.cancel() }
        visibility.update(publication(local), permitted: allowed(local), foreground: foreground,
                          picture: picture, unlocked: unlocked)
    }

    /// `front`: which way a camera that has to be opened looks; nil keeps the way it last did.
    func change(generation: Int, enabled: Bool, flip: Bool, front: Bool? = nil) async throws {
        guard let room, let own, self.generation == generation, !enabled || allowed(room.localParticipant)
        else { throw CancellationError() }
        defer { if self.room === room { refresh(room) } }
        if flip { return try await own.flip() }
        guard enabled else { return await turnOff() }
        if let front { own.front = front }
        try await own.goOnAir()
    }

    /// For the user, and for a camera or background that failed: viewers must not be left with a frozen
    /// picture, and must not see the room instead. Does not wait for a server that is slow to answer.
    func turnOff() async {
        publishing?.cancel()
        await own?.goOffAir()
        if let room { refresh(room) }
    }

    func openPreview() async throws {
        guard let own else { throw CancellationError() }
        try await own.openPreview()
    }

    func closePreview() {
        own?.closePreview()
        NativeShareVideo.preview.teardown()
    }

    /// The app's photo screen takes the camera, from this room and from any joined meanwhile. Returns when it is free.
    func lend() async {
        lent = true
        await own?.lend()
        if let room { refresh(room) }
    }

    /// Throws when the camera does not come back to a call that had it.
    func takeBack() async throws {
        lent = false
        defer { if let room { refresh(room) } }
        try await own?.takeBack()
    }

    /// Whether the camera belongs on the air, now or once it is back: what a new room has to go on with.
    var isSending: Bool { own?.isPaused == true || room?.localParticipant.isCameraEnabled() == true }

    func refresh(_ room: Room) {
        guard self.room === room, let localId = room.localParticipant.identity?.stringValue else { return }
        let local = room.localParticipant
        let permitted = allowed(local)
        var cameras = [String]()
        var muted = [String]()
        var visible = [String: VideoTrack]()
        var ratios = [String: Double]()
        var participants: [Participant] = [local]
        for remote in room.remoteParticipants.values { participants.append(remote) }
        for participant in participants {
            guard let id = participant.identity?.stringValue else { continue }
            if participant !== local {
                let mic = participant.trackPublications.values.first { $0.source == .microphone }
                if remoteMicMuted(mic?.isMuted) { muted.append(id) }
            }
            guard participant.isCameraEnabled(), participant !== local || permitted else { continue }
            cameras.append(id)
            guard !hidden.contains(id),
                  let track = participant.trackPublications.values.first(where: { $0.source == .camera })?.track as? VideoTrack
            else { continue }
            visible[id] = track
            if let size = track.dimensions, size.width > 0, size.height > 0 {
                ratios[id] = Double(size.width) / Double(size.height)
            }
        }
        for (id, track) in tracks where visible[id] !== track {
            track.remove(delegate: self)
            NativeShareVideo.cameras.setTrack(nil, for: id)
        }
        for (id, track) in visible where tracks[id] !== track {
            track.add(delegate: self)
            NativeShareVideo.cameras.setTrack(track, for: id)
        }
        tracks = visible
        own?.roomChanged(allowed: permitted)
        state = ["generation": generation, "localId": localId, "allowed": permitted,
                 "front": own?.front != false, "ratios": ratios,
                 "cameras": cameras, "muted": muted, "reconnecting": room.connectionState == .reconnecting,
                 "paused": own?.isPaused == true]
        onChange?(state)
    }

    @objc(track:didUpdateDimensions:)
    nonisolated func track(_ track: VideoTrack, didUpdateDimensions dimensions: Dimensions?) {
        Task { @MainActor [weak self] in
            guard let self, let room = self.room, self.tracks.values.contains(where: { $0 === track }) else { return }
            self.refresh(room)
        }
    }
}

extension RoomCameras: ShotCameraCall {}

/// Every camera track is made here: one the SDK made would know nothing about the chosen background.
extension RoomCameras: OwnCameraDevice {
    private func ensureUsable() async throws {
        guard UIApplication.shared.applicationState == .active, await AVCaptureDevice.requestAccess(for: .video),
              UIApplication.shared.applicationState == .active else { throw CancellationError() }
    }

    func open(front: Bool) async throws -> LocalVideoTrack {
        try await ensureUsable()
        let track = await LocalVideoTrack.createEffectCamera(position: front ? .front : .back)
        // Has to be set before the session starts, and this capture may go on the air later.
        if let camera = track.capturer as? CameraCapturer, camera.isMultitaskingAccessSupported {
            camera.isMultitaskingAccessEnabled = true
        }
        do {
            try await track.start()
        } catch {
            try? await track.stop()
            throw error
        }
        return track
    }

    func publish(_ track: LocalVideoTrack) async throws {
        guard let room else { throw CancellationError() }
        let local = room.localParticipant
        await visibility.beginManualChange()
        defer { visibility.endManualChange() }
        try await ensureUsable()
        guard self.room === room, allowed(local) else { throw CancellationError() }
        if !isPublished(track) {
            let publish = Task<Void, Error> {
                try Task.checkCancellation()
                _ = try await withTaskCancellationHandler {
                    try await local.publish(videoTrack: track)
                } onCancel: {
                    // The server may take its time to answer. The camera must not wait for it.
                    Task { try? await track.stop() }
                }
                // A server acknowledgement can race cancellation.
                try Task.checkCancellation()
            }
            publishing = publish
            defer { publishing = nil }
            do {
                try await publish.value
            } catch where isPublished(track) && !publish.isCancelled {
                // Refused because a reconnect has just published it again.
            }
        }
        // Paused, or paused when the room last dropped it.
        if let publication = publication(local), publication.isMuted { try await publication.unmute() }
        // Stopped by a pause that failed; nothing happens when it runs.
        try await track.start()
        guard self.room === room, allowed(local) else { throw CancellationError() }
    }

    func unpublish(_ track: LocalVideoTrack) async {
        await takeBack(track)
        // The room stops what it lets go of.
        try? await track.start()
    }

    func isPublished(_ track: LocalVideoTrack) -> Bool {
        room.flatMap { publication($0.localParticipant) }?.track === track
    }

    func turn(_ track: LocalVideoTrack, front: Bool) async throws {
        try await (track.capturer as? CameraCapturer)?.switchCameraPosition()
    }

    func free(_ track: LocalVideoTrack) async {
        await takeBack(track)
        try? await track.stop()
    }

    private func takeBack(_ track: LocalVideoTrack) async {
        guard let local = room?.localParticipant, let publication = publication(local), publication.track === track else { return }
        await visibility.beginManualChange()
        defer { visibility.endManualChange() }
        try? await local.unpublish(publication: publication)
    }
}

extension LocalTrackPublication: CameraPublication {
    fileprivate var cameraCapture: CameraCapturer? {
        (track as? LocalVideoTrack)?.capturer as? CameraCapturer
    }

    var supportsPicture: Bool { cameraCapture?.isMultitaskingAccessEnabled == true }

    func stopCapture() async {
        do { try await track?.stop() }
        catch { print("[NativeVoice] could not stop camera capture") }
    }
}
