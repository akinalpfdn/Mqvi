import XCTest
@testable import CallSupport

final class PendingMediaReportsTests: XCTestCase {
    func testColdLaunchBufferIsBoundedScopedAndExpires() throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let binding = try XCTUnwrap(RingBinding(server: "https://example.org", registration: "row", accountScope: "a"))
        let store = PendingMediaReports(defaults: defaults)
        let now = Date()
        for code in 0...9 { store.append(event: "callkit.incoming.refused", code: code, now: now) }
        store.append(event: "callkit.incoming.refused", code: 9, now: now)
        let cold = PendingMediaReports(defaults: defaults)
        XCTAssertTrue(cold.take(binding: binding, server: binding.server, scope: "b").isEmpty)
        XCTAssertTrue(cold.take(binding: binding, server: "https://other.org", scope: "a").isEmpty)
        let rows = cold.take(binding: binding, server: binding.server, scope: "a")
        XCTAssertEqual(rows.compactMap { $0["code"] as? Int }, Array(2...9))
        XCTAssertTrue(cold.take(binding: binding, server: binding.server, scope: "a").isEmpty)
        store.append(event: "mic.switch.failed", code: 1, now: now.addingTimeInterval(-86401))
        XCTAssertTrue(cold.take(binding: binding, server: binding.server, scope: "a").isEmpty)
    }
}
