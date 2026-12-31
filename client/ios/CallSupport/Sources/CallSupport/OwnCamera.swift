/// What OwnCamera needs from the phone and the room.
@MainActor
protocol OwnCameraDevice: AnyObject {
    associatedtype Track

    /// A capture that runs, not published.
    func open(front: Bool) async throws -> Track
    /// Sends it to the room. Also brings back one the room dropped or paused.
    func publish(_ track: Track) async throws
    /// Takes it back, if the room has it, and leaves it running.
    func unpublish(_ track: Track) async
    func isPublished(_ track: Track) -> Bool
    func turn(_ track: Track, front: Bool) async throws
    /// Takes it back too.
    func free(_ track: Track) async
}

/// The user's own camera in one room: a single capture, used by the call, by the background picker's
/// preview, or by both. Android has the same class (voice/OwnCamera.kt).
///
/// Callers only say what they want. One loop, one step at a time, brings the camera there and reads the
/// wishes again before every step, so a wish that changed meanwhile is never carried out late. What the
/// room lists as published is asked only to take something back: that list is briefly empty while a
/// room reconnects or closes.
///
/// The app's own photo screen borrows the camera: nothing is captured while it is lent, and the wishes wait.
@MainActor
final class OwnCamera<Device: OwnCameraDevice> {
    typealias Track = Device.Track

    private let device: Device
    private let show: (Track?) -> Void
    /// An open preview lost its picture without anybody asking for one just now.
    private let previewLost: () -> Void

    var front = true
    private var onAir = false
    private var previewing = false
    private var left = false
    private var lent: Bool
    /// Others see this camera again once it is back.
    var isPaused: Bool { lent && onAir }

    private var track: Track?
    private var published = false
    private var isShown = false
    private var running: Task<Void, Never>?

    private var airError: Error?
    private var previewError: Error?
    private var previewCallers = 0

    init(device: Device, lent: Bool = false, show: @escaping (Track?) -> Void, previewLost: @escaping () -> Void) {
        self.lent = lent
        self.device = device
        self.show = show
        self.previewLost = previewLost
    }

    /// Throws when the camera cannot go on the air. Turned off meanwhile, it simply returns.
    func goOnAir() async throws {
        guard !left else { throw CancellationError() }
        onAir = true
        airError = nil
        // Also when it is thought to be: the room may have dropped or paused it.
        published = false
        await settle()
        if let airError { throw airError }
    }

    func goOffAir() async {
        onAir = false
        await settle()
    }

    func openPreview() async throws {
        guard !left else { throw CancellationError() }
        previewing = true
        previewError = nil
        previewCallers += 1
        await settle()
        previewCallers -= 1
        if let previewError { throw previewError }
    }

    func closePreview() {
        previewing = false
        present()
        Task { await settle() }
    }

    /// Returns when the camera is free for somebody else.
    func lend() async {
        lent = true
        await settle()
    }

    /// Throws when others were to see the camera and it does not open any more.
    func takeBack() async throws {
        lent = false
        airError = nil
        await settle()
        if let airError { throw airError }
    }

    /// Only while others can see it.
    func flip() async throws {
        guard let held = track, onAir, published else { throw CancellationError() }
        try await device.turn(held, front: !front)
        front.toggle()
    }

    /// The room changed what it allows or holds. A reconnect can publish a camera again that was turned off.
    func roomChanged(allowed: Bool) {
        if !allowed { onAir = false }
        guard let held = track, !onAir, device.isPublished(held) else { return }
        Task { await settle() }
    }

    /// The room is going or gone. Whatever is still under way finds nothing left to do.
    func leave() {
        left = true
        onAir = false
        previewing = false
        present()
        guard let held = track else { return }
        track = nil
        Task { await device.free(held) }
    }

    /// In a task of its own: a caller that gives up must not leave a step half done.
    private func settle() async {
        let before = running
        let task = Task {
            await before?.value
            while await step() {}
        }
        running = task
        await task.value
    }

    /// Does the next thing on the way to what is wanted. False when there is nothing left to do.
    private func step() async -> Bool {
        if left { return false }
        guard let held = track else {
            guard !lent, onAir || previewing else { return false }
            await open()
            return true
        }
        if lent || (!onAir && !previewing) {
            track = nil
            published = false
            present()
            await device.free(held)
        } else if !onAir, published || device.isPublished(held) {
            published = false
            await device.unpublish(held)
        } else if onAir, !published {
            await publish(held)
        } else {
            present()
            return false
        }
        return true
    }

    private func open() async {
        do {
            let made = try await device.open(front: front)
            if left { await device.free(made) } else { track = made }
        } catch {
            if left { return }
            if onAir { airError = error }
            onAir = false
            losePreview(error)
        }
    }

    private func publish(_ held: Track) async {
        do {
            try await device.publish(held)
            if !left { published = true }
        } catch {
            if left { return }
            if onAir { airError = error }
            onAir = false
            // How far it got is not known, so it is taken back either way.
            published = true
        }
    }

    private func losePreview(_ error: Error) {
        guard previewing else { return }
        previewing = false
        previewError = error
        if previewCallers == 0 { previewLost() }
    }

    private func present() {
        let shows = previewing && track != nil
        guard shows != isShown else { return }
        isShown = shows
        show(shows ? track : nil)
    }
}
