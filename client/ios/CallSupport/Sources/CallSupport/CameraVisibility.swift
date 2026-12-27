/// Only an existing publication muted here may be resumed. A new room, a manual
/// switch or loss of publishing permission cancels that permission to resume.
@MainActor
protocol CameraPublication: AnyObject {
    var isMuted: Bool { get }
    var supportsPicture: Bool { get }
    func mute() async throws
    func unmute() async throws
    func stopCapture() async
}

@MainActor
final class CameraVisibility {
    private weak var current: CameraPublication?
    private weak var paused: CameraPublication?
    private var visible = false
    private var revoked = false
    private var manual = false
    private var job: Task<Void, Never>?
    private var revision = 0

    func update(_ camera: CameraPublication?, permitted: Bool, foreground: Bool, picture: Bool, unlocked: Bool) {
        if current !== camera { revoked = false }
        if !permitted { revoked = true }
        if current !== camera || revoked { paused = nil }
        current = camera
        visible = unlocked && (foreground || (picture && camera?.supportsPicture == true))
        guard !manual, job == nil, let camera, needsChange(camera) else { return }
        let revision = self.revision
        job = Task { [weak self] in
            guard let self else { return }
            defer { if revision == self.revision { self.job = nil } }
            while revision == self.revision, !self.manual, let target = self.current, self.needsChange(target) {
                let resume = target.isMuted
                self.paused = !resume && !self.revoked ? target : nil
                do {
                    if resume {
                        try await target.unmute()
                    } else {
                        try await target.mute()
                    }
                } catch {
                    // Never leave capture running after a failed visibility transition.
                    await target.stopCapture()
                    if revision == self.revision, self.current === target { self.paused = nil }
                    return
                }
                guard revision == self.revision, self.current === target else {
                    if resume { await target.stopCapture() }
                    continue
                }
                // A disconnected track may no longer reflect the requested state.
                if target.isMuted == resume {
                    self.paused = nil
                    return
                }
            }
        }
    }

    private func needsChange(_ camera: CameraPublication) -> Bool {
        if !visible || revoked { return !camera.isMuted }
        return paused === camera && camera.isMuted
    }

    func beginManualChange() async {
        manual = true
        paused = nil
        await job?.value
    }

    func endManualChange() {
        manual = false
        revoked = false
    }

    func detach() {
        revision += 1
        job?.cancel()
        job = nil
        manual = false
        revoked = false
        current = nil
        paused = nil
    }

    /// The camera is off only until the app can be seen again.
    var isPaused: Bool { paused != nil }

    func settled() async { await job?.value }
}
