import Foundation

/// The server's moves, followed one at a time, the newest winning. Mirrors Android's MoveQueue.kt.
///
/// One worker takes the newest move and follows it; a move that arrives meanwhile cancels only that
/// follow, and the worker goes on to the newer one. The server wants the user in the newer target, and
/// the older join would only delay that past the courier's deadline (measured 2026-12-13: a join stuck
/// on a refused mic publish ignored the next move and the user was removed). A resend of a move already
/// taken is dropped.
@MainActor
final class VoiceMoveQueue<Move> {
    private let seqOf: (Move) -> Int
    /// Joins the move's room; throws CancellationError when cancelled or replaced meanwhile.
    private let follow: @MainActor (Move) async throws -> Void
    private let onMoved: @MainActor (Move) -> Void
    private let onFailed: @MainActor (Move, Error) -> Void

    /// The newest move taken. The server numbers moves from its start time, so this only grows.
    private var newestSeq = 0
    private var pending: Move?
    private var worker: Task<Void, Never>?
    /// Which worker is the live one: a cleared worker still unwinding must not mark a newer one done.
    private var workerID = 0
    /// The follow in progress; a newer move cancels it.
    private var current: Task<Void, Never>?

    init(seqOf: @escaping (Move) -> Int,
         follow: @escaping @MainActor (Move) async throws -> Void,
         onMoved: @escaping @MainActor (Move) -> Void,
         onFailed: @escaping @MainActor (Move, Error) -> Void) {
        self.seqOf = seqOf
        self.follow = follow
        self.onMoved = onMoved
        self.onFailed = onFailed
    }

    func offer(_ move: Move) {
        let seq = seqOf(move)
        guard seq > newestSeq else { return }
        newestSeq = seq
        pending = move
        current?.cancel()
        guard worker == nil else { return }
        workerID += 1
        let id = workerID
        worker = Task { @MainActor [weak self] in
            await self?.drain()
            if let self, self.workerID == id { self.worker = nil }
        }
    }

    /// The page connected or left: that is the call now, and nothing taken is followed any more.
    func clear() {
        pending = nil
        current?.cancel()
        current = nil
        worker?.cancel()
        worker = nil
        workerID += 1
    }

    private func drain() async {
        while !Task.isCancelled, let move = pending {
            pending = nil
            let job = Task { @MainActor [weak self] in
                guard let self else { return }
                do {
                    try await self.follow(move)
                    // Swift cancellation is cooperative: a join may finish after a newer move cancelled it.
                    guard !Task.isCancelled else { return }
                    self.onMoved(move)
                } catch {
                    if Task.isCancelled || error is CancellationError { return }
                    // A newer move is the call now; this one's failure says nothing about it.
                    if self.pending == nil { self.onFailed(move, error) }
                }
            }
            current = job
            // Returns once the follow is done or, cancelled, fully unwound: two joins never overlap.
            await job.value
            if current == job { current = nil }
        }
    }
}
