import Foundation
import XCTest
@testable import CallSupport

@MainActor
final class CallAudioRouteTests: XCTestCase {
    @MainActor private final class Session: CallRouteSession {
        var current: CallDevice? = .speaker
        var ports: [CallDevice] = [.speaker, .earpiece]
        var calls: [CallDevice] = []
        var event: (@MainActor (CallAudioRoute.Event) -> Void)?
        var reject: CallDevice?
        var deferred = false
        var proximity = false
        func monitorProximity(_ enabled: Bool) { proximity = enabled }
        func observe(_ change: @escaping @MainActor (CallAudioRoute.Event) -> Void) { event = change }
        func stop() { event = nil }
        func read() -> CallRouteReading {
            .init(ports: ports.map { .init(device: $0, name: $0.kind == .bluetooth ? "Buds" : nil) }, current: current)
        }
        func apply(_ device: CallDevice) throws {
            calls.append(device)
            if reject == device { throw CancellationError() }
            if !deferred { current = device == .automatic ? ports.first : device }
        }
    }

    private let buds = CallDevice(.bluetooth, uid: "private-A")
    private let other = CallDevice(.bluetooth, uid: "private-B")
    private let wired = CallDevice(.wired, uid: "jack")
    private let defaults = UserDefaults(suiteName: "mqvi.test.route.\(UUID())")!
    private let session = Session()
    private var events = [CallAudioRoute.State]()
    private var results = [String?]()
    private var now: TimeInterval = 0
    private lazy var route = CallAudioRoute(session: session, defaults: defaults, timeoutNS: 10_000_000,
                                             uptime: { [weak self] in self?.now ?? 0 }) { [weak self] in
        self?.events.append($0)
    }

    private func pick(_ kind: String) {
        let state = route.state
        guard let id = state.devices.first(where: { $0.kind == kind })?.id else { return XCTFail(kind) }
        select(id, state)
    }

    private func select(_ id: String, _ state: CallAudioRoute.State) {
        route.select(id: id, generation: state.generation, revision: state.revision) { [weak self] in
            self?.results.append($0)
        }
    }

    func testProximityFollowsActualReceiverDuringPendingSwitchesAndHardwareChanges() async {
        CallDevice.earpiece.save(defaults)
        session.ports += [buds, wired]
        session.deferred = true
        route.attach(active: true)
        XCTAssertFalse(session.proximity)
        session.current = .earpiece
        route.refresh()
        XCTAssertTrue(session.proximity)
        pick("bluetooth")
        XCTAssertTrue(session.proximity)
        session.current = buds
        session.event?(.hardware)
        XCTAssertFalse(session.proximity)
        session.ports.removeAll { $0 == buds }
        session.current = .earpiece
        session.event?(.hardware)
        XCTAssertTrue(session.proximity)
        for output: CallDevice? in [wired, .speaker, .other, nil] {
            session.current = output
            route.refresh()
            XCTAssertFalse(session.proximity)
        }
    }

    func testProximityWaitsForCallKitAndReleasesOnInterruptionOrTeardown() async {
        CallDevice.earpiece.save(defaults)
        route.attach(active: false)
        XCTAssertFalse(session.proximity)
        route.setActive(true)
        XCTAssertTrue(session.proximity)
        session.event?(.interrupted)
        XCTAssertFalse(session.proximity)
        session.event?(.resumed)
        XCTAssertTrue(session.proximity)
        route.setActive(false)
        XCTAssertFalse(session.proximity)
        route.setActive(true)
        let old = session.event
        route.detach()
        XCTAssertFalse(session.proximity)
        route.attach(active: false)
        old?(.resumed)
        XCTAssertFalse(session.proximity)
    }

    func testColdAnswerAndRejoinWaitForActivation() async {
        CallDevice.earpiece.save(defaults)
        route.attach(active: false)
        XCTAssertEqual(route.state.status, "waiting")
        session.event?(.hardware)
        XCTAssertTrue(session.calls.isEmpty)
        route.setActive(true)
        route.setActive(true)
        XCTAssertEqual(session.calls, [.earpiece])
        route.setActive(false)
        XCTAssertNil(route.state.currentId)
        route.attach(active: true)
        XCTAssertEqual(session.calls, [.earpiece, .earpiece])
        XCTAssertEqual(route.state.currentId, route.state.preferredId)
    }

    func testRoomProtectsAudioDuringCallKitRefusalAndInterruptionUntilDetach() async {
        XCTAssertFalse(route.ownsSession)
        route.attach(active: false)
        XCTAssertTrue(route.ownsSession)
        route.setActive(true) // The SDK took over after CallKit refused the channel.
        XCTAssertTrue(route.ownsSession)
        session.event?(.interrupted)
        XCTAssertTrue(route.ownsSession)
        route.detach()
        XCTAssertFalse(route.ownsSession)
    }

    func testAutomaticAndUnsupportedReceiver() async {
        CallDevice.earpiece.save(defaults)
        session.ports = [.speaker]
        route.attach(active: true)
        XCTAssertEqual(route.state.devices.map(\.kind), ["automatic", "speaker"])
        XCTAssertEqual(session.calls, [.automatic])
        XCTAssertNil(route.state.preferredId)
        pick("automatic")
        XCTAssertEqual(CallDevice.load(defaults), .automatic)
        XCTAssertEqual(route.state.preferredId, "automatic")
    }

    func testDisconnectAndReturnMatchUIDEvenIfLabelsAreIdentical() async {
        session.ports += [buds, other]
        route.attach(active: true)
        let old = route.state
        XCTAssertEqual(Set(old.devices.map(\.id)).count, 5)
        XCTAssertFalse(String(describing: old).contains("private-A"))
        pick("bluetooth")
        XCTAssertEqual(CallDevice.load(defaults), buds)
        session.ports.removeAll { $0 == buds }
        session.current = other
        session.event?(.hardware)
        XCTAssertEqual(session.calls.last, .automatic)
        XCTAssertEqual(CallDevice.load(defaults), buds)
        XCTAssertNil(route.state.preferredId)
        session.ports.append(buds)
        session.event?(.hardware)
        XCTAssertEqual(session.calls.last, buds)
        XCTAssertEqual(route.state.currentId, route.state.preferredId)
        select("automatic", old)
        XCTAssertEqual(results.last!, "stale")
    }

    func testNewUserChoiceCancelsRestore() async {
        wired.save(defaults)
        session.ports.append(wired)
        route.attach(active: true)
        session.ports.removeLast()
        session.event?(.hardware)
        pick("earpiece")
        session.ports.append(wired)
        session.current = wired
        session.event?(.hardware)
        XCTAssertEqual(session.calls.last, .earpiece)
        XCTAssertEqual(CallDevice.load(defaults), .earpiece)
    }

    func testSystemMenuSelectionIsRememberedWithoutWritingBack() async {
        session.ports.append(buds)
        route.attach(active: true)
        let count = session.calls.count
        now += 2
        session.current = buds
        session.event?(.possibleSelection(previous: .speaker))
        XCTAssertEqual(CallDevice.load(defaults), buds)
        XCTAssertEqual(session.calls.count, count)
        route.detach()
        route.attach(active: true)
        XCTAssertEqual(session.calls.last, buds)
    }

    func testForegroundReadsBeforeSystemNotificationKeepThePreviousOutput() async {
        session.ports.append(buds)
        route.attach(active: true)
        now += 2
        session.current = buds
        route.refresh()
        route.refresh()
        XCTAssertEqual(CallDevice.load(defaults), .automatic)
        session.event?(.possibleSelection(previous: .speaker))
        XCTAssertEqual(CallDevice.load(defaults), buds)
        XCTAssertEqual(route.state.currentId, route.state.preferredId)
        XCTAssertEqual(session.calls, [.automatic])
    }

    func testForegroundReadCannotTurnHotplugOrOldTransitionIntoPreference() async {
        route.attach(active: true)
        now += 2
        session.ports.append(buds)
        session.current = buds
        route.refresh()
        session.event?(.possibleSelection(previous: .speaker))
        XCTAssertEqual(CallDevice.load(defaults), .automatic)
        session.current = .speaker
        route.refresh()
        session.event?(.hardware)
        session.event?(.possibleSelection(previous: buds))
        XCTAssertEqual(CallDevice.load(defaults), .automatic)
        session.current = .earpiece
        route.refresh()
        now += 10
        session.event?(.possibleSelection(previous: .speaker))
        XCTAssertEqual(CallDevice.load(defaults), .automatic)
    }

    func testAutomaticHardwareAndUnknownChangesDoNotOverwriteIntent() async {
        route.attach(active: true)
        now += 2
        session.ports.append(buds)
        session.current = buds
        session.event?(.possibleSelection(previous: .speaker))
        session.current = .speaker
        session.event?(.refresh)
        session.current = .earpiece
        session.event?(.possibleSelection(previous: buds))
        XCTAssertEqual(CallDevice.load(defaults), .automatic)
        XCTAssertEqual(session.calls.count, 1)
    }

    func testAutomaticOutputSettlingDoesNotBecomeASavedSpeakerChoice() async {
        CallDevice.earpiece.save(defaults)
        route.attach(active: true)
        now += 3
        session.deferred = true
        pick("automatic")
        session.current = .speaker
        session.event?(.possibleSelection(previous: .earpiece))
        XCTAssertEqual(CallDevice.load(defaults), .automatic)
        now += 2
        session.current = .earpiece
        session.event?(.possibleSelection(previous: .speaker))
        XCTAssertEqual(CallDevice.load(defaults), .earpiece)
    }

    func testSystemChoiceSupersedesUnconfirmedRequest() async {
        session.ports.append(buds)
        route.attach(active: true)
        session.deferred = true
        pick("bluetooth")
        now += 2
        session.current = .earpiece
        session.event?(.possibleSelection(previous: .speaker))
        XCTAssertEqual(results, ["superseded"])
        XCTAssertEqual(CallDevice.load(defaults), .earpiece)
        session.deferred = false
        session.current = buds
        session.event?(.possibleSelection(previous: .earpiece))
        XCTAssertEqual(CallDevice.load(defaults), .earpiece)
        XCTAssertEqual(session.current, .earpiece)
        XCTAssertEqual(route.state.currentId, route.state.preferredId)
        XCTAssertEqual(session.calls, [.automatic, buds, .earpiece])
        XCTAssertEqual(results, ["superseded"])
    }

    func testLateTargetAfterSystemChoiceIsCorrectedOnlyOnceEvenAfterForegroundRead() async {
        session.ports.append(buds)
        route.attach(active: true)
        session.deferred = true
        pick("bluetooth")
        now += 2
        session.current = .earpiece
        session.event?(.possibleSelection(previous: .speaker))
        session.current = buds
        route.refresh()
        session.event?(.possibleSelection(previous: .earpiece))
        XCTAssertEqual(session.calls.last, .earpiece)
        let count = session.calls.count
        route.refresh()
        session.event?(.possibleSelection(previous: .earpiece))
        XCTAssertEqual(session.calls.count, count)
        XCTAssertEqual(CallDevice.load(defaults), .earpiece)
    }

    func testAnotherSystemChoiceRetiresTheLateWriteGuard() async {
        session.ports.append(buds)
        route.attach(active: true)
        session.deferred = true
        pick("bluetooth")
        now += 2
        session.current = .earpiece
        session.event?(.possibleSelection(previous: .speaker))
        session.current = .speaker
        session.event?(.possibleSelection(previous: .earpiece))
        session.current = buds
        session.event?(.possibleSelection(previous: .speaker))
        XCTAssertEqual(CallDevice.load(defaults), buds)
        XCTAssertEqual(session.calls, [.automatic, buds])
        XCTAssertEqual(results, ["superseded"])
    }

    func testInterruptionRejectsPendingAndDoesNotRestoreUntilActivation() async {
        route.attach(active: true)
        session.deferred = true
        pick("earpiece")
        session.event?(.interrupted)
        XCTAssertEqual(results, ["unavailable"])
        route.setActive(false)
        let count = session.calls.count
        session.event?(.resumed)
        XCTAssertEqual(session.calls.count, count)
        route.setActive(true)
        XCTAssertEqual(session.calls.last, .automatic)
    }

    func testRetiredRoomCannotChangeReplacement() async {
        route.attach(active: true)
        let oldCallback = session.event
        session.deferred = true
        pick("earpiece")
        let oldState = route.state
        route.attach(active: true)
        XCTAssertEqual(results, ["superseded"])
        session.current = .earpiece
        oldCallback?(.possibleSelection(previous: .speaker))
        XCTAssertEqual(CallDevice.load(defaults), .automatic)
        select("automatic", oldState)
        XCTAssertEqual(results.last!, "stale")
        route.detach()
        XCTAssertNil(session.event)
        XCTAssertEqual(route.state.status, "idle")
    }

    func testRejectedChangeRollsBackAndCannotPersist() async {
        CallDevice.speaker.save(defaults)
        route.attach(active: true)
        session.reject = .earpiece
        pick("earpiece")
        XCTAssertEqual(results, ["failed"])
        XCTAssertNil(route.state.pendingId)
        XCTAssertEqual(session.calls.suffix(2), [.earpiece, .speaker])
        XCTAssertEqual(CallDevice.load(defaults), .speaker)
    }

    func testTimeoutAndLateCallbackDoNotSave() async throws {
        route.attach(active: true)
        session.deferred = true
        pick("earpiece")
        try await Task.sleep(nanoseconds: 80_000_000)
        XCTAssertEqual(results, ["failed"])
        now += 2
        session.current = .earpiece
        session.event?(.possibleSelection(previous: .speaker))
        XCTAssertEqual(CallDevice.load(defaults), .automatic)
        XCTAssertNil(route.state.pendingId)
    }

    func testRapidSelectionsAndRemoval() async {
        session.ports.append(wired)
        route.attach(active: true)
        session.deferred = true
        pick("earpiece")
        pick("wired")
        session.current = .earpiece
        session.event?(.possibleSelection(previous: .speaker))
        session.ports.removeLast()
        session.event?(.hardware)
        XCTAssertEqual(results, ["superseded", "unavailable"])
        XCTAssertEqual(CallDevice.load(defaults), .automatic)
    }

    func testUnsupportedSystemOutputIsReadOnlyAndStableRefreshIsSilent() async {
        route.attach(active: true)
        session.current = .other
        session.event?(.possibleSelection(previous: .speaker))
        pick("other")
        let count = events.count
        route.refresh()
        XCTAssertEqual(events.count, count)
        XCTAssertEqual(results, ["unavailable"])
        XCTAssertEqual(CallDevice.load(defaults), .automatic)
    }
}
