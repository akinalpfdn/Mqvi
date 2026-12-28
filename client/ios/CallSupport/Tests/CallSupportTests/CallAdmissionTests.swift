import XCTest
@testable import CallSupport

final class CallAdmissionTests: XCTestCase {
    private let id = UUID().uuidString.lowercased()
    private let server = "HTTPS://example.invalid"

    func testNotificationUsesOnlyRegisteredServerAndMatchingInstallation() throws {
        let binding = try XCTUnwrap(RingBinding(server: server, registration: "phone"))
        var payload = ["call_id": id, "registration_id": "phone", "ring_key": String(repeating: "f", count: 64),
                       "call_type": "video", "server": "https://other.invalid"]
        XCTAssertNil(RingAction(payload: payload, binding: nil))
        let action = try XCTUnwrap(RingAction(payload: payload, binding: binding))
        XCTAssertTrue(action.video)
        XCTAssertEqual(action.binding.server, server)
        payload["registration_id"] = "ipad"
        XCTAssertNil(RingAction(payload: payload, binding: binding))
        payload["registration_id"] = "phone"
        payload["call_id"] = "invalid"
        XCTAssertNil(RingAction(payload: payload, binding: binding))
        payload["call_id"] = id
        payload["ring_key"] = ""
        XCTAssertNil(RingAction(payload: payload, binding: binding))
        for bad in ["http://example.invalid", "https://user@example.invalid", "https://example.invalid?x"] {
            XCTAssertNil(RingBinding(server: bad, registration: "phone"))
        }
    }

    func testGroupNotificationHasSeparateActionAndCallIdentifiers() throws {
        let binding = try XCTUnwrap(RingBinding(server: server, registration: "phone"))
        let ring = UUID().uuidString.lowercased()
        var payload = ["call_id": id, "registration_id": "phone", "ring_key": String(repeating: "f", count: 64),
                       "type": "group_call", "group_id": "team", "membership_id": "member", "ring_id": ring]
        let action = try XCTUnwrap(RingAction(payload: payload, binding: binding))
        XCTAssertEqual(action.notificationId, ring)
        XCTAssertEqual(action.callId, id)
        XCTAssertEqual(action.groupPeer, "group:team:member")
        payload["ring_id"] = "../other"
        XCTAssertNil(RingAction(payload: payload, binding: binding))
    }

    func testOnlyCurrentInstanceCanAdopt() throws {
        var owner = try XCTUnwrap(DirectOwner(id: id, server: server, instance: "native", caller: false,
                                              endKey: "key", interval: 5000, awaitingPage: true))
        XCTAssertFalse(owner.adopt(id: id, server: server, from: "old", instance: "next"))
        XCTAssertFalse(owner.adopt(id: id, server: "https://other.invalid", from: "native", instance: "next"))
        XCTAssertFalse(owner.adopt(id: "other", server: server, from: "native", instance: "next"))
        XCTAssertTrue(owner.awaitingPage)
        XCTAssertTrue(owner.adopt(id: id, server: server, from: "native", instance: "page"))
        XCTAssertFalse(owner.awaitingPage)
        XCTAssertEqual(owner.endKey, "key")
        XCTAssertFalse(owner.adopt(id: id, server: server, from: "native", instance: "late"))
    }
}

extension CallAdmissionTests {
    @MainActor func testEndBeforeResponseNeverReopensOrReplacesAnotherCall() async throws {
        let session = DirectCallCoordinator()
        let ring = try XCTUnwrap(DirectOwner(id: id, server: server, instance: "native", caller: false,
                                             endKey: "key", interval: 5000, awaitingPage: true))
        XCTAssertTrue(session.begin(id))
        XCTAssertFalse(session.begin(id))
        XCTAssertNil(session.end(id))
        XCTAssertFalse(session.claim(ring))
        let next = UUID().uuidString.lowercased()
        XCTAssertTrue(session.begin(next))
        XCTAssertFalse(session.claim(ring))
        XCTAssertNil(session.end(id))
        XCTAssertEqual(session.pending, next)
    }

    @MainActor func testPageCannotReplaceRingingOrAdoptedOwner() async throws {
        let session = DirectCallCoordinator()
        let ring = try XCTUnwrap(DirectOwner(id: id, server: server, instance: "native", caller: false,
                                             endKey: "key", interval: 5000, awaitingPage: true))
        let page = try XCTUnwrap(DirectOwner(id: id, server: server, instance: "page", caller: false,
                                             endKey: nil, interval: nil))
        XCTAssertTrue(session.begin(id))
        XCTAssertFalse(session.claim(page))
        XCTAssertTrue(session.claim(ring))
        XCTAssertFalse(session.claim(page))
        XCTAssertTrue(session.adopt(id: id, server: server, from: "native", instance: "page"))
        XCTAssertFalse(session.claim(ring))
        XCTAssertEqual(session.end(id)?.endKey, "key")
        XCTAssertFalse(session.occupied)
    }
}

extension CallAdmissionTests {
    func testBindingSeparatesAccountChangeFromRegistrationRotation() throws {
        let initial = try XCTUnwrap(RingBinding(server: server, registration: "id", accountScope: "a"))
        XCTAssertFalse(initial.replaces(nil))
        XCTAssertFalse(initial.replaces(initial))
        XCTAssertFalse(try XCTUnwrap(RingBinding(server: server, registration: "new", accountScope: "a")).replaces(initial))
        XCTAssertTrue(try XCTUnwrap(RingBinding(server: server, registration: "id", accountScope: "b")).replaces(initial))
        XCTAssertTrue(try XCTUnwrap(RingBinding(server: "https://other.invalid", registration: "id", accountScope: "a")).replaces(initial))
    }

    @MainActor func testLogoutReleasesNotificationWithoutWaitingForAdoption() async throws {
        let session = DirectCallCoordinator()
        let owner = try XCTUnwrap(DirectOwner(id: id, server: server, instance: "native", caller: false,
                                              endKey: "key", interval: 5000, awaitingPage: true))
        XCTAssertTrue(session.begin(id))
        XCTAssertTrue(session.claim(owner))
        session.startHeartbeat(video: true) { _ in }
        let joining = session.generation
        XCTAssertEqual(session.end(try XCTUnwrap(session.callID))?.endKey, "key")
        XCTAssertNotEqual(joining, session.generation)
        XCTAssertFalse(session.pendingVideo)
        XCTAssertFalse(session.occupied)
        XCTAssertFalse(session.adopt(id: id, server: server, from: "native", instance: "page"))
        XCTAssertTrue(session.begin(UUID().uuidString.lowercased()))
    }
}

extension CallAdmissionTests {
    func testLockedAnswerRestoresDeviceSwitchesAndRespectsEarlyCallKitChanges() throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        XCTAssertFalse(CallAudioPreferences(defaults: defaults).muted)
        CallAudioPreferences(muted: true, deafened: false).save(in: defaults)
        XCTAssertTrue(CallAudioPreferences(defaults: defaults).applying(systemMute: nil).muted)
        CallAudioPreferences(muted: false, deafened: true).save(in: defaults)
        let restored = CallAudioPreferences(defaults: defaults)
        XCTAssertTrue(restored.muted)
        XCTAssertTrue(restored.deafened)
        XCTAssertTrue(restored.applying(systemMute: true).deafened)
        XCTAssertEqual(restored.applying(systemMute: false), CallAudioPreferences(muted: false, deafened: false))
    }
}

extension CallAdmissionTests {
    @MainActor func testForegroundOffersLiveNotificationOnlyUntilAdopted() async throws {
        let session = DirectCallCoordinator()
        let owner = try XCTUnwrap(DirectOwner(id: id, server: server, instance: "system", caller: false,
                                              endKey: "key", interval: 5000, awaitingPage: true))
        XCTAssertTrue(session.begin(id))
        XCTAssertTrue(session.claim(owner))
        XCTAssertNil(session.adoptable(live: true, foreground: false))
        XCTAssertNil(session.adoptable(live: false, foreground: true))
        XCTAssertEqual(session.adoptable(live: true, foreground: true)?.id, id)
        XCTAssertTrue(session.adopt(id: id, server: server, from: "system", instance: "page"))
        XCTAssertEqual(session.adoptable(live: true, foreground: true)?.awaitingPage, false)
    }

    @MainActor func testOnlyAReplacementPageCanRetireADroppedRoom() async throws {
        let session = DirectCallCoordinator()
        let owner = try XCTUnwrap(DirectOwner(id: id, server: server, instance: "page", caller: false,
                                              endKey: "key", interval: 5000))
        XCTAssertTrue(session.claim(owner))
        XCTAssertNil(session.orphanedDrop(server: server, instance: "new"))
        session.awaitRejoin(timeout: 0) { _ in XCTFail("stale timeout") }
        XCTAssertNil(session.orphanedDrop(server: "https://other.invalid", instance: "new"))
        XCTAssertNil(session.orphanedDrop(server: server, instance: "page"))
        XCTAssertEqual(session.orphanedDrop(server: server, instance: "new"), id)
        XCTAssertFalse(session.adopt(id: id, server: server, from: "page", instance: "new"))
        XCTAssertTrue(session.claim(owner))
        await Task.yield()
        XCTAssertNil(session.orphanedDrop(server: server, instance: "new"))
        XCTAssertEqual(session.owner?.id, id)
    }

    @MainActor func testLostDropEventReleasesOwnerAndAllowsNextCall() async throws {
        let session = DirectCallCoordinator()
        let owner = try XCTUnwrap(DirectOwner(id: id, server: server, instance: "page", caller: false,
                                              endKey: "key", interval: 5000))
        XCTAssertTrue(session.claim(owner))
        let expired = expectation(description: "bounded native cleanup")
        session.awaitRejoin(timeout: 0) { dropped in
            XCTAssertEqual(session.end(dropped)?.endKey, "key")
            expired.fulfill()
        }
        await fulfillment(of: [expired], timeout: 1)
        XCTAssertTrue(session.begin(UUID().uuidString.lowercased()))
    }
}

extension CallAdmissionTests {
    func testRoomChangeDropsWatchesButRetainsUnmaskedPreferences() {
        var playback = RoomPlayback()
        playback.fallback = 0.5
        playback.microphone = ["peer": 0]
        playback.screenShare = ["peer": 0.25]
        XCTAssertTrue(playback.watch(["peer"], callID: nil, ownerID: nil))
        playback.leaveRoom()
        XCTAssertFalse(playback.watch(["peer"], callID: nil, ownerID: id))
        XCTAssertTrue(playback.watched.isEmpty)
        XCTAssertEqual(playback.gain(for: "peer", share: false, deafened: false), 0)
        XCTAssertEqual(playback.gain(for: "other", share: false, deafened: false), 0.5)
        XCTAssertTrue(playback.watch(["peer"], callID: id, ownerID: id))
        XCTAssertEqual(playback.gain(for: "peer", share: true, deafened: true), 0)
        XCTAssertEqual(playback.gain(for: "peer", share: true, deafened: false), 0.25)
        playback.leaveRoom()
        XCTAssertFalse(playback.watch(["peer"], callID: id, ownerID: nil))
        XCTAssertTrue(playback.watched.isEmpty)
    }
}

extension CallAdmissionTests {
    func testWhatBecomesOfACallWhoseRoomIsGone() throws {
        func owner(group: String? = nil, rejoin: String? = nil, awaitingPage: Bool = false) throws -> DirectOwner {
            try XCTUnwrap(DirectOwner(id: id, server: server, instance: "app", caller: true, endKey: "key",
                                      interval: 5000, awaitingPage: awaitingPage, groupId: group, rejoinKey: rejoin))
        }
        let stayed = try owner(), movedHere = try owner(rejoin: "rejoin")
        // Asleep and pushed out by the user's other device.
        XCTAssertEqual(CallDrop.of(pushedOut: true, owner: stayed, foreground: false), .moved)
        XCTAssertEqual(CallDrop.of(pushedOut: true, owner: movedHere, foreground: false), .rejoin)
        for call in [stayed, movedHere] {
            XCTAssertEqual(CallDrop.of(pushedOut: false, owner: call, foreground: false), .end)
            XCTAssertEqual(CallDrop.of(pushedOut: true, owner: call, foreground: true), .page)
            XCTAssertEqual(CallDrop.of(pushedOut: false, owner: call, foreground: true), .page)
        }
        // Answered on the lock screen, the page has not taken it over yet.
        XCTAssertEqual(CallDrop.of(pushedOut: true, owner: try owner(awaitingPage: true), foreground: true), .moved)
        for pushedOut in [true, false] {
            let team = try owner(group: "team", rejoin: "rejoin")
            XCTAssertEqual(CallDrop.of(pushedOut: pushedOut, owner: team, foreground: true), .rejoin)
        }
    }

    @MainActor func testEveryHeldCallKeepsAskingUntilItEnds() async throws {
        let session = DirectCallCoordinator()
        let ring = try XCTUnwrap(DirectOwner(id: id, server: server, instance: "native", caller: false,
                                             endKey: "key", interval: 5000, awaitingPage: true))
        XCTAssertTrue(session.begin(id))
        XCTAssertTrue(session.claim(ring))
        let started = expectation(description: "heartbeat")
        let stopped = expectation(description: "stopped with the call")
        var adopted = false
        session.startHeartbeat(video: true) { owner in
            XCTAssertEqual(owner.endKey, "key")
            started.fulfill()
            while !Task.isCancelled { try? await Task.sleep(nanoseconds: 1_000_000) }
            XCTAssertTrue(adopted)
            stopped.fulfill()
        }
        await fulfillment(of: [started], timeout: 1)
        // The page takes over; asleep, it would never hear that the call moved.
        XCTAssertTrue(session.adopt(id: id, server: server, from: "native", instance: "page"))
        XCTAssertFalse(session.pendingVideo)
        try await Task.sleep(nanoseconds: 20_000_000)
        adopted = true
        XCTAssertNotNil(session.end(id))
        await fulfillment(of: [stopped], timeout: 1)
    }

    @MainActor func testAPagesOwnCallAsksToo() async throws {
        let session = DirectCallCoordinator()
        let page = try XCTUnwrap(DirectOwner(id: id, server: server, instance: "page", caller: true,
                                             endKey: "key", interval: 5000))
        XCTAssertTrue(session.claim(page))
        let started = expectation(description: "heartbeat")
        session.startHeartbeat(video: true) { _ in started.fulfill() }
        XCTAssertFalse(session.pendingVideo)
        await fulfillment(of: [started], timeout: 1)
    }
}
