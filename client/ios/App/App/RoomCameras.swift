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
    private let visibility = CameraVisibility()
    private var publishing: Task<Void, Error>?
    private(set) var hidden = Set<String>()
    private(set) var state: [String: Any] = [:]
    var onChange: (([String: Any]) -> Void)?
    var onPreviewFailed: (() -> Void)?
    private lazy var preview = PreviewCapture<VideoTrack>.camera { [weak self] in self?.onPreviewFailed?() }

    func attach(_ room: Room) {
        generation += 1
        self.room = room
        refresh(room)
    }

    func detach() {
        publishing?.cancel()
        publishing = nil
        visibility.detach()
        closePreview()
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

    func change(generation: Int, enabled: Bool, flip: Bool, front: Bool = true) async throws {
        guard let room, self.generation == generation, !changing else { throw CancellationError() }
        let local = room.localParticipant
        changing = true
        defer {
            if self.room === room {
                changing = false
                visibility.endManualChange()
                refresh(room)
            }
        }
        await visibility.beginManualChange()
        guard self.room === room else { throw CancellationError() }
        if enabled {
            guard allowed(local), UIApplication.shared.applicationState == .active,
                  await AVCaptureDevice.requestAccess(for: .video),
                  self.room === room, allowed(local), UIApplication.shared.applicationState == .active
            else { throw CancellationError() }
        }
        if flip {
            guard enabled, local.isCameraEnabled(), let camera = publication(local)?.cameraCapture else { throw CancellationError() }
            try await camera.switchCameraPosition()
        } else if enabled && publication(local) == nil {
            // Configure before LiveKit starts the AVCaptureSession. Later toggles reuse this track.
            await preview.release()
            let track = await LocalVideoTrack.createEffectCamera(position: front ? .front : .back)
            guard self.room === room, allowed(local), UIApplication.shared.applicationState == .active,
                  publication(local) == nil else { throw CancellationError() }
            if let camera = track.capturer as? CameraCapturer, camera.isMultitaskingAccessSupported {
                camera.isMultitaskingAccessEnabled = true
            }
            let publish = Task<Void, Error> {
                try Task.checkCancellation()
                let published = try await withTaskCancellationHandler {
                    try await local.publish(videoTrack: track)
                } onCancel: {
                    Task {
                        do { try await track.stop() }
                        catch { print("[NativeVoice] could not stop cancelled camera") }
                    }
                }
                // A server acknowledgement can race cancellation.
                if Task.isCancelled {
                    try await Task { try await published.mute() }.value
                    throw CancellationError()
                }
            }
            publishing = publish
            defer { if self.room === room { publishing = nil } }
            try await publish.value
        } else if enabled {
            // Never setCamera(enabled: true): without a publication it would create a camera of its
            // own, one that knows nothing about the chosen background.
            await preview.release()
            guard self.room === room, allowed(local) else { throw CancellationError() }
            try await publication(local)?.unmute()
        } else {
            try await local.setCamera(enabled: false)
        }
        if enabled && (self.room !== room || !allowed(local)) {
            try await local.setCamera(enabled: false)
            throw CancellationError()
        }
    }

    /// Viewers must not be left with a frozen picture, and must not see the room instead.
    func effectFailed() async {
        guard let local = room?.localParticipant, local.isCameraEnabled() || changing else { return }
        publishing?.cancel()
        do { try await change(generation: generation, enabled: false, flip: false) }
        catch { await publication(local)?.stopCapture() }
    }

    func openPreview() async throws {
        let own = room.flatMap { publication($0.localParticipant) }
        try await preview.open(published: ownCamera, front: own?.cameraCapture?.position != .back)
    }

    /// The app is on the screen again. A paused camera that could not come back leaves an open preview
    /// to start its own.
    func returned() {
        Task {
            await visibility.settled()
            if let room { refresh(room) }
        }
    }

    func closePreview() {
        preview.close()
        NativeShareVideo.preview.teardown()
    }

    private var ownCamera: VideoTrack? {
        guard let local = room?.localParticipant, local.isCameraEnabled() else { return nil }
        return publication(local)?.track as? VideoTrack
    }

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
        preview.follow(published: ownCamera, returns: visibility.isPaused)
        state = ["generation": generation, "localId": localId, "allowed": permitted,
                 "front": publication(local)?.cameraCapture?.position != .back, "ratios": ratios,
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
