import XCTest
@testable import CallSupport

final class CallRecentsTests: XCTestCase {
    private let server = "https://test.mqvi.net"
    private let suite = UUID().uuidString
    private lazy var defaults = UserDefaults(suiteName: suite)!
    private lazy var history = CallRecents(defaults: defaults)

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    func testColdLaunchKeepsDestinationAndVideoButDoesNotReplayIntent() {
        let handle = history.handle(peer: "one", server: server, scope: "me", video: true)
        XCTAssertNotEqual(handle, history.handle(peer: "two", server: server, scope: "me", video: true))
        XCTAssertNotEqual(handle, history.handle(peer: "one", server: server, scope: "me", video: false))
        XCTAssertTrue(history.enqueue(handle: handle, video: nil, now: 1))
        let cold = CallRecents(defaults: defaults)
        XCTAssertEqual(cold.handle(peer: "one", server: server, scope: "me", video: true), handle)
        XCTAssertNil(cold.take(server: server, scope: "me", now: 2))
        XCTAssertTrue(cold.enqueue(handle: handle, video: nil, now: 3))
        XCTAssertFalse(cold.enqueue(handle: handle, video: nil, now: 4))
        XCTAssertEqual(cold.take(server: server, scope: "me", now: 5), .dial(peer: "one", video: true))
        XCTAssertNil(cold.take(server: server, scope: "me", now: 6))
        XCTAssertFalse(cold.enqueue(handle: handle, video: nil, now: 6))
    }

    func testLatestSelectionAndExplicitAudioWin() {
        let one = history.handle(peer: "one", server: server, scope: "me", video: false)
        let two = history.handle(peer: "two", server: server, scope: "me", video: true)
        XCTAssertTrue(history.enqueue(handle: one, video: nil, now: 1))
        XCTAssertTrue(history.enqueue(handle: two, video: false, now: 2))
        XCTAssertEqual(history.take(server: server, scope: "me", now: 3), .dial(peer: "two", video: false))
    }

    func testChannelAndLegacyRecordsNeitherWakeThePageNorReplaceAPendingDM() {
        let handle = history.handle(peer: "one", server: server, scope: "me", video: true)
        let cold = CallRecents(defaults: defaults)
        let unknown = ["General Voice 2", "old display name", "mqvi-channel", "mqvi-" + UUID().uuidString.lowercased()]
        for id in unknown {
            XCTAssertFalse(cold.enqueue(handle: id, video: false, now: 1))
            XCTAssertNil(cold.take(server: server, scope: "me", now: 2))
        }
        XCTAssertTrue(cold.enqueue(handle: handle, video: nil, now: 3))
        XCTAssertFalse(cold.enqueue(handle: "General Voice 2", video: false, now: 4))
        XCTAssertEqual(cold.take(server: server, scope: "me", now: 5), .dial(peer: "one", video: true))
    }

    func testWrongAccountServerAndExpiredRequestsAreConsumed() {
        let handle = history.handle(peer: "one", server: server, scope: "me", video: false)
        for (id, url, scope, age) in [(handle, server, "other", 1.0), (handle, "https://mqvi.net", "me", 1),
                                      (handle, server, "me", 31)] {
            let cold = CallRecents(defaults: defaults)
            XCTAssertTrue(cold.enqueue(handle: id, video: nil, now: 1))
            XCTAssertEqual(cold.take(server: url, scope: scope, now: 1 + age), .unavailable)
            XCTAssertNil(cold.take(server: server, scope: "me", now: 2 + age))
        }
    }

    func testLogoutAndUnboundRingsCannotDial() {
        let handle = history.handle(peer: "one", server: server, scope: "me", video: true)
        XCTAssertTrue(history.enqueue(handle: handle, video: nil, now: 1))
        history.clear()
        XCTAssertNil(history.take(server: server, scope: "me", now: 2))
        let unbound = history.handle(peer: "one", server: server, scope: nil, video: true)
        for id in [handle, unbound] {
            let cold = CallRecents(defaults: defaults)
            XCTAssertFalse(cold.enqueue(handle: id, video: true, now: 3))
            XCTAssertNil(cold.take(server: server, scope: "me", now: 4))
        }
    }
}
