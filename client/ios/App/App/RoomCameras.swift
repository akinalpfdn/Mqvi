import AVFoundation
import LiveKit
import UIKit

/// The room owns publication and subscription. Views only follow the page's layout.
@MainActor
final class RoomCameras: NSObject, TrackDelegate {
    private weak var room: Room?
    private var generation = 0
    private var tracks: [String: VideoTrack] = [:]
    private var changing = false
    private(set) var hidden = Set<String>()
    private(set) var state: [String: Any] = [:]
    var onChange: (([String: Any]) -> Void)?

    func attach(_ room: Room) {
        generation += 1
        self.room = room
        refresh(room)
    }

    func detach() {
        room = nil
        changing = false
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

    private func capturer(_ local: LocalParticipant) -> CameraCapturer? {
        let camera = local.trackPublications.values.first { $0.source == .camera }
        return (camera?.track as? LocalVideoTrack)?.capturer as? CameraCapturer
    }

    func change(generation: Int, enabled: Bool, flip: Bool) async throws {
        guard let room, self.generation == generation, !changing else { throw CancellationError() }
        let local = room.localParticipant
        changing = true
        defer {
            if self.room === room {
                changing = false
                refresh(room)
            }
        }
        if enabled {
            guard allowed(local), UIApplication.shared.applicationState == .active,
                  await AVCaptureDevice.requestAccess(for: .video),
                  self.room === room, allowed(local), UIApplication.shared.applicationState == .active
            else { throw CancellationError() }
        }
        if flip {
            guard enabled, local.isCameraEnabled(), let camera = capturer(local) else { throw CancellationError() }
            try await camera.switchCameraPosition()
        } else {
            try await local.setCamera(enabled: enabled)
        }
        if enabled && (self.room !== room || !allowed(local)) {
            try await local.setCamera(enabled: false)
            throw CancellationError()
        }
    }

    func refresh(_ room: Room) {
        guard self.room === room, let localId = room.localParticipant.identity?.stringValue else { return }
        let local = room.localParticipant
        let permitted = allowed(local)
        if !permitted && !changing && local.isCameraEnabled() {
            Task { [weak self] in
                guard let self, self.room === room, !self.allowed(local) else { return }
                try? await self.change(generation: self.generation, enabled: false, flip: false)
            }
        }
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
        state = ["generation": generation, "localId": localId, "allowed": permitted,
                 "front": capturer(local)?.position != .back, "ratios": ratios,
                 "cameras": cameras, "muted": muted, "reconnecting": room.connectionState == .reconnecting]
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
