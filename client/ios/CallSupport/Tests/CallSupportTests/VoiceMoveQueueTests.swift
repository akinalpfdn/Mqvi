import Foundation
import XCTest
@testable import CallSupport

/// The move queue against the sequences measured on 2026-12-13 (Android logcat + LiveKit journal):
/// a join stuck on a refused mic publish while the next move arrived, and two moves 1 ms apart.
@MainActor
final class VoiceMoveQueueTests: XCTestCase {

    /// A join that waits until it is let go, as the SDK's did on a refused publish.
    @MainActor
    private final class Gate {
        private var waiting: [CheckedContinuation<Void, Error>] = []
        private var opened = false

        func wait() async throws {
            if opened { return }
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { waiting.append($0) }
            } onCancel: {
                Task { @MainActor in self.cancelAll() }
            }
        }

        func open() {
            opened = true
            waiting.forEach { $0.resume() }
            waiting = []
        }

        private func cancelAll() {
            waiting.forEach { $0.resume(throwing: CancellationError()) }
            waiting = []
        }
    }

    @MainActor
    private final class Harness {
        var joins: [Int] = []
        var moved: [Int] = []
        var failed: [Int] = []
        var cancelled: [Int] = []
        var gates: [Int: Gate] = [:]
        var failures: [Int: Error] = [:]
        var running = 0
        var maxRunning = 0
        var queue: VoiceMoveQueue<Int>!

        init() {
            queue = VoiceMoveQueue<Int>(
                seqOf: { $0 },
                follow: { [unowned self] seq in // the harness outlives every test's queue
                    self.joins.append(seq)
                    self.running += 1
                    self.maxRunning = max(self.maxRunning, self.running)
                    defer { self.running -= 1 }
                    do {
                        // A real join suspends (about half a second, measured 2026-12-13); a gate holds it longer.
                        if let gate = self.gates[seq] {
                            try await gate.wait()
                        } else {
                            for _ in 0..<5 { await Task.yield() }
                            try Task.checkCancellation()
                        }
                    } catch {
                        self.cancelled.append(seq)
                        throw error
                    }
                    if let failure = self.failures[seq] { throw failure }
                },
                onMoved: { [unowned self] in self.moved.append($0) },
                onFailed: { [unowned self] seq, _ in self.failed.append(seq) }
            )
        }

        @discardableResult
        func gate(_ seq: Int) -> Gate {
            let gate = Gate()
            gates[seq] = gate
            return gate
        }
    }

    /// Lets every task the queue started run as far as it can.
    private func settle() async {
        for _ in 0..<50 { await Task.yield() }
    }

    func testShouldFollowAMoveWhenNoOtherIsInProgress() async {
        let h = Harness()

        h.queue.offer(1)
        await settle()

        XCTAssertEqual(h.moved, [1])
    }

    func testShouldCancelAStuckJoinAndFollowTheNewerMoveWhenItArrivesMidJoin() async {
        let h = Harness()
        h.gate(487) // never opens: the publish the server refused

        h.queue.offer(487)
        await settle()
        h.queue.offer(488)
        await settle()

        XCTAssertEqual(h.cancelled, [487])
        XCTAssertEqual(h.moved, [488])
    }

    func testShouldFollowTheSecondOfTwoMovesOfferedBackToBack() async {
        let h = Harness()

        h.queue.offer(499)
        h.queue.offer(500)
        await settle()

        XCTAssertEqual(h.moved, [500])
    }

    func testShouldFollowTheNewestOfTwoMovesOfferedBackToBackWhileAJoinRuns() async {
        let h = Harness()

        h.queue.offer(518)
        await Task.yield()
        h.queue.offer(519)
        h.queue.offer(520)
        await settle()

        XCTAssertEqual(h.moved, [520])
    }

    func testShouldNeverRunTwoJoinsAtOnce() async {
        let h = Harness()
        h.gate(1)
        h.gate(2)

        h.queue.offer(1)
        await settle()
        h.queue.offer(2)
        await settle()
        h.queue.offer(3)
        await settle()

        XCTAssertEqual(h.maxRunning, 1)
        XCTAssertEqual(h.moved, [3])
    }

    func testShouldDropAResendOfTheMoveInProgress() async {
        let h = Harness()
        let gate = h.gate(5)

        h.queue.offer(5)
        await settle()
        h.queue.offer(5)
        await settle()
        gate.open()
        await settle()

        XCTAssertEqual(h.joins, [5])
        XCTAssertEqual(h.moved, [5])
    }

    func testShouldDropAMoveOlderThanOneAlreadyTaken() async {
        let h = Harness()

        h.queue.offer(9)
        await settle()
        h.queue.offer(8)
        await settle()

        XCTAssertEqual(h.joins, [9])
    }

    func testShouldReportNeitherMovedNorFailedForAMoveANewerOneCancelled() async {
        let h = Harness()
        h.gate(1)

        h.queue.offer(1)
        await settle()
        h.queue.offer(2)
        await settle()

        XCTAssertEqual(h.moved, [2])
        XCTAssertEqual(h.failed, [])
    }

    func testShouldNotReportAMoveWhoseJoinFinishedAfterANewerOneCancelledIt() async {
        let h = Harness()
        // A join that ignores cancellation and finishes anyway, as an SDK connect may.
        var release: CheckedContinuation<Void, Never>?
        h.queue = VoiceMoveQueue<Int>(
            seqOf: { $0 },
            follow: { seq in
                if seq == 1 { await withCheckedContinuation { release = $0 } }
                h.joins.append(seq)
            },
            onMoved: { h.moved.append($0) },
            onFailed: { seq, _ in h.failed.append(seq) }
        )

        h.queue.offer(1)
        await settle()
        h.queue.offer(2)
        await settle()
        release?.resume()
        await settle()

        XCTAssertEqual(h.moved, [2])
    }

    func testShouldStopFollowingWhenThePageConnectsOrLeaves() async {
        let h = Harness()
        h.gate(1)

        h.queue.offer(1)
        await settle()
        h.queue.clear()
        await settle()

        XCTAssertEqual(h.cancelled, [1])
        XCTAssertEqual(h.moved, [])
        XCTAssertEqual(h.failed, [])
    }

    func testShouldDropAResendOfAMoveTakenBeforeThePageConnected() async {
        let h = Harness()
        h.gate(1)

        h.queue.offer(1)
        await settle()
        h.queue.clear()
        h.queue.offer(1)
        await settle()

        XCTAssertEqual(h.joins, [1])
    }

    func testShouldReportAFailedMove() async {
        let h = Harness()
        h.failures[1] = NSError(domain: "test", code: 1)

        h.queue.offer(1)
        await settle()

        XCTAssertEqual(h.failed, [1])
    }

    func testShouldFollowAMoveOfferedAfterAnEarlierOneFinished() async {
        let h = Harness()

        h.queue.offer(1)
        await settle()
        h.queue.offer(2)
        await settle()

        XCTAssertEqual(h.moved, [1, 2])
    }
}
