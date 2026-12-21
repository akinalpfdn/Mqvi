import Foundation

/// A silent join has no publication. Never infer the peer's mute from local subscription.
func remoteMicMuted(_ publicationMuted: Bool?) -> Bool {
    publicationMuted ?? true
}

/// A room's microphone, as SerialMic switches it.
@MainActor
protocol MicTarget: AnyObject {
    var mayPublish: Bool { get }
    var isEnabled: Bool { get }
    func setEnabled(_ enabled: Bool) async throws
}

/// Brings the room's microphone to what the page wants, one switch at a time. Mirrors Android's SerialMic.kt.
///
/// A publish can take the SDK's full add-track deadline when the server refuses it (measured
/// 2026-12-13), so it runs here, outside the join: a join reports at once and a move can follow. A
/// change made while a switch runs is applied after it, the last one winning.
@MainActor
final class SerialMic {
    /// The page's mic switch; kept across rooms.
    private(set) var wanted = false

    /// CallKit can change the local switch while the page and its socket sleep.
    /// Neither a requested unmute nor a late publication alone proves capture.
    var isPublishing: Bool {
        guard let target else { return false }
        return wanted && target.mayPublish && target.isEnabled
    }

    private let onError: @MainActor (Error) -> Void
    private var target: MicTarget?
    private var job: Task<Void, Never>?
    private var running = false
    private var dirty = false
    // Bumped when the room goes, so a switch abandoned there cannot mark a newer one as done.
    private var generation = 0

    init(onError: @escaping @MainActor (Error) -> Void) {
        self.onError = onError
    }

    /// The joined room's microphone; what was wanted meanwhile is applied now.
    func attach(_ newTarget: MicTarget) {
        detach()
        target = newTarget
        sync()
    }

    /// The room is going: a switch still running there is abandoned.
    func detach() {
        job?.cancel()
        job = nil
        target = nil
        running = false
        generation += 1
    }

    /// Applied to the attached room; with none (still joining) attach applies it.
    func set(_ enabled: Bool) {
        wanted = enabled
        sync()
    }

    /// The publish permission changed: a mic the server took away comes back if it is still wanted.
    func refresh() {
        sync()
    }

    /// Waits for the switches asked for so far.
    func settled() async {
        await job?.value
    }

    private func sync() {
        guard let current = target else { return }
        dirty = true
        guard !running else { return }
        running = true
        let mine = generation
        job = Task { @MainActor [weak self] in
            while let self, self.dirty, self.target === current, !Task.isCancelled {
                self.dirty = false
                let want = self.wanted
                // Without the permission a publish is refused; the permission update brings it back.
                if current.isEnabled == want || (want && !current.mayPublish) { continue }
                do {
                    try await current.setEnabled(want)
                } catch is CancellationError {
                    break
                } catch {
                    self.onError(error)
                }
            }
            if let self, self.generation == mine { self.running = false }
        }
    }
}
