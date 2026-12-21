import Foundation
import XCTest
@testable import CallSupport

/// The microphone switched outside the join, one switch at a time (a refused publish holds, measured 2026-12-13).
@MainActor
final class SerialMicTests: XCTestCase {
    func testRemoteMicBadgeFromSilentJoinToUnpublish() {
        let publication: [Bool?] = [nil, false, true, false, nil]
        XCTAssertEqual(publication.map(remoteMicMuted), [true, false, true, false, true])
    }


    private final class FakeMic: MicTarget {
        var mayPublish: Bool
        var isEnabled = false
        var calls: [Bool] = []
        var cancelled = 0
        var failNext = false
        /// Each publish waits for the next release, as a slow or refused one does.
        var holds = 0
        private var waiting: [CheckedContinuation<Void, Error>] = []

        init(mayPublish: Bool = true) {
            self.mayPublish = mayPublish
        }

        func setEnabled(_ enabled: Bool) async throws {
            calls.append(enabled)
            if failNext {
                failNext = false
                throw NSError(domain: "test", code: 1)
            }
            // A publish suspends even when it goes through; a hold keeps it until released.
            for _ in 0..<3 { await Task.yield() }
            try Task.checkCancellation()
            if holds > 0 {
                holds -= 1
                do {
                    try await withTaskCancellationHandler {
                        try await withCheckedThrowingContinuation { waiting.append($0) }
                    } onCancel: {
                        Task { @MainActor in self.cancelAll() }
                    }
                } catch {
                    cancelled += 1
                    throw error
                }
            }
            isEnabled = enabled
        }

        func release() {
            waiting.forEach { $0.resume() }
            waiting = []
        }

        private func cancelAll() {
            waiting.forEach { $0.resume(throwing: CancellationError()) }
            waiting = []
        }
    }

    func testBackgroundSpeechRequiresPermissionAndAnOpenMic() async {
        let mic = SerialMic { _ in XCTFail("unexpected capture failure") }
        let room = FakeMic()
        mic.attach(room)
        mic.set(true)
        XCTAssertFalse(mic.isPublishing)
        await mic.settled()
        XCTAssertTrue(mic.isPublishing)
        room.mayPublish = false
        XCTAssertFalse(mic.isPublishing)
        room.mayPublish = true
        mic.set(false)
        XCTAssertFalse(mic.isPublishing)
        await mic.settled()
        mic.set(true)
        await mic.settled()
        XCTAssertTrue(mic.isPublishing)
        mic.detach()
        XCTAssertFalse(mic.isPublishing)
    }

    private func settle() async {
        for _ in 0..<50 { await Task.yield() }
    }

    func testShouldRecordASwitchMadeWhileJoiningAndApplyItOnceTheRoomIsIn() async {
        let mic = SerialMic { _ in }
        let room = FakeMic()

        mic.set(true)
        await settle()
        mic.attach(room)
        await settle()

        XCTAssertTrue(room.isEnabled)
    }

    func testShouldApplyOnlyTheLastOfTheSwitchesMadeDuringASlowPublish() async {
        let mic = SerialMic { _ in }
        let room = FakeMic()
        room.holds = 1
        mic.attach(room)

        mic.set(true)
        await settle()
        mic.set(false)
        mic.set(true)
        mic.set(false)
        room.release()
        await settle()

        XCTAssertEqual(room.calls, [true, false])
        XCTAssertFalse(room.isEnabled)
    }

    func testShouldNotPublishWithoutThePermissionAndPublishOnceItComesBack() async {
        let mic = SerialMic { _ in }
        let room = FakeMic(mayPublish: false)
        mic.attach(room)

        mic.set(true)
        await settle()
        let beforeGrant = room.calls
        room.mayPublish = true
        mic.refresh()
        await settle()

        XCTAssertEqual(beforeGrant, [])
        XCTAssertTrue(room.isEnabled)
    }

    func testShouldMuteWithoutThePermission() async {
        let mic = SerialMic { _ in }
        let room = FakeMic(mayPublish: false)
        room.isEnabled = true
        mic.attach(room)

        mic.set(false)
        await settle()

        XCTAssertFalse(room.isEnabled)
    }

    func testShouldAbandonAStuckPublishWhenTheRoomGoes() async {
        let mic = SerialMic { _ in }
        let room = FakeMic()
        room.holds = 1
        mic.attach(room)

        mic.set(true)
        await settle()
        mic.detach()
        await settle()

        XCTAssertEqual(room.cancelled, 1)
    }

    func testShouldSwitchTheNewRoomAndLeaveTheOldOneWhenAttachedElsewhereMidPublish() async {
        let mic = SerialMic { _ in }
        let old = FakeMic()
        old.holds = 1
        let next = FakeMic()
        mic.set(true)
        mic.attach(old)
        await settle()

        mic.attach(next)
        await settle()

        XCTAssertEqual(old.cancelled, 1)
        XCTAssertTrue(next.isEnabled)
    }

    func testShouldSettleOnlyAfterTheSwitchIsDone() async {
        let mic = SerialMic { _ in }
        let room = FakeMic()
        room.holds = 1
        mic.attach(room)
        var settled = false

        mic.set(true)
        Task { @MainActor in
            await mic.settled()
            settled = true
        }
        await settle()
        let beforePublish = settled
        room.release()
        await settle()

        XCTAssertFalse(beforePublish)
        XCTAssertTrue(settled)
    }

    func testShouldGoOnAfterAFailedSwitch() async {
        var errors = 0
        let mic = SerialMic { _ in errors += 1 }
        let room = FakeMic()
        room.failNext = true
        mic.attach(room)

        mic.set(true)
        await settle()
        mic.refresh()
        await settle()

        XCTAssertEqual(errors, 1)
        XCTAssertTrue(room.isEnabled)
    }
}
