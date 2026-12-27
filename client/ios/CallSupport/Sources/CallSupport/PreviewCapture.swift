/// The user's own camera for the background picker: the published one while it is on, else a capture
/// of its own that is never published.
@MainActor
final class PreviewCapture<Track> {
    private let start: (_ front: Bool) async throws -> Track
    private let stop: (Track) async -> Void
    private let show: (Track?) -> Void
    /// The picture was lost under an open preview and could not be brought back.
    private let failed: () -> Void

    private var isOpen = false
    /// Counts openings and releases, so that a capture that finishes starting late knows it is not wanted.
    private var revision = 0
    private var own: Track?
    private var stopping: Task<Void, Never>?
    private var showsPublished = false
    /// The room only paused its camera and will bring it back.
    private var awaitsReturn = false
    private var front = true

    init(start: @escaping (Bool) async throws -> Track, stop: @escaping (Track) async -> Void,
         show: @escaping (Track?) -> Void, failed: @escaping () -> Void) {
        self.start = start
        self.stop = stop
        self.show = show
        self.failed = failed
    }

    func open(published: Track?, front: Bool) async throws {
        isOpen = true
        awaitsReturn = false
        self.front = front
        await release()
        let current = revision
        guard isOpen else { throw CancellationError() }
        if let published { return present(published, isPublished: true) }
        let track = try await start(front)
        guard isOpen, current == revision else {
            await stop(track)
            throw CancellationError()
        }
        own = track
        present(track, isPublished: false)
    }

    func close() {
        isOpen = false
        awaitsReturn = false
        drop()
        present(nil, isPublished: false)
    }

    /// Gives the camera up. Waits for it: two captures of one camera interrupt each other.
    func release() async {
        drop()
        await stopping?.value
    }

    /// Takes the capture away at once, so that a preview opened right after a close is not the one stopped.
    private func drop() {
        revision += 1
        guard let track = own else { return }
        own = nil
        present(nil, isPublished: false)
        let before = stopping
        stopping = Task {
            await before?.value
            await stop(track)
        }
    }

    /// The room's camera went on or off under an open preview. `returns`: it is only paused, as in an
    /// app that left the screen, where no capture of its own could start either.
    func follow(published: Track?, returns: Bool) {
        guard isOpen, own == nil else { return }
        if let published {
            awaitsReturn = false
            return present(published, isPublished: true)
        }
        guard showsPublished || awaitsReturn else { return }
        present(nil, isPublished: false)
        awaitsReturn = returns
        if returns { return }
        Task {
            do { try await open(published: nil, front: front) }
            catch where !(error is CancellationError) { failed() }
            catch {}
        }
    }

    private func present(_ track: Track?, isPublished: Bool) {
        showsPublished = isPublished
        show(track)
    }
}
