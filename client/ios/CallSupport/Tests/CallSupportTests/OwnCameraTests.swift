import XCTest
@testable import CallSupport

@MainActor
final class OwnCameraTests: XCTestCase {
    private final class Capture {
        let front: Bool
        var freed = false
        init(front: Bool) { self.front = front }
    }

    private struct Refused: Error {}

    /// Holds a step until it is opened.
    @MainActor
    private final class Gate {
        private var waiting = [CheckedContinuation<Void, Never>]()
        private(set) var isClosed = false
        func close() { isClosed = true }
        func open() {
            isClosed = false
            let all = waiting
            waiting = []
            all.forEach { $0.resume() }
        }
        func pass() async {
            if isClosed { await withCheckedContinuation { waiting.append($0) } }
        }
    }

    /// A phone and a room that behave like the real ones, and that fail the test on any misuse.
    private final class World: OwnCameraDevice {
        var made = [Capture]()
        var published: Capture?
        var shown: Capture?
        var lost = 0
        var refusesOpen = false
        var refusesPublish = false
        let opening = Gate(), publishing = Gate()
        var live: [Capture] { made.filter { !$0.freed } }

        func open(front: Bool) async throws -> Capture {
            await opening.pass()
            if refusesOpen { throw Refused() }
            XCTAssertEqual(live.count, 0, "two captures of one camera")
            made.append(Capture(front: front))
            return made.last!
        }

        func publish(_ track: Capture) async throws {
            await publishing.pass()
            if track.freed || refusesPublish { throw Refused() }
            published = track
        }

        func unpublish(_ track: Capture) async {
            await Task.yield()
            if published === track { published = nil }
        }

        func isPublished(_ track: Capture) -> Bool { published === track }
        func turn(_ track: Capture, front: Bool) async throws {}

        func free(_ track: Capture) async {
            XCTAssertFalse(track.freed, "freed twice")
            XCTAssertFalse(shown === track, "freed under its view")
            await unpublish(track)
            track.freed = true
        }
    }

    private func make() -> (OwnCamera<World>, World) {
        let world = World()
        return (OwnCamera(device: world, show: { world.shown = $0 }, previewLost: { world.lost += 1 }), world)
    }

    private func settle() async {
        for _ in 0..<60 { await Task.yield() }
    }

    func testShouldPutThePreviewedCaptureItselfOnTheAir() async throws {
        let (camera, world) = make()
        try await camera.openPreview()
        XCTAssertNil(world.published)
        try await camera.goOnAir()
        XCTAssertEqual(world.made.count, 1)
        XCTAssertTrue(world.published === world.shown)
        await camera.goOffAir()
        XCTAssertNil(world.published)
        XCTAssertNotNil(world.shown, "the preview goes on")
        camera.closePreview()
        await settle()
        XCTAssertTrue(world.live.isEmpty)
    }

    func testShouldNotOpenASecondCaptureWhileTheFirstIsStillGoingOnTheAir() async throws {
        let (camera, world) = make()
        world.publishing.close()
        let on = Task { try await camera.goOnAir() }
        await settle()
        let preview = Task { try await camera.openPreview() }
        await settle()
        world.publishing.open()
        try await on.value
        try await preview.value
        XCTAssertEqual(world.made.count, 1)
        XCTAssertTrue(world.published === world.shown)
    }

    func testShouldKeepTheOneCaptureWhileTheRoomReconnects() async throws {
        let (camera, world) = make()
        try await camera.goOnAir()
        world.published = nil
        try await camera.openPreview()
        camera.roomChanged(allowed: true)
        await settle()
        XCTAssertEqual(world.made.count, 1)
        XCTAssertNotNil(world.shown)
    }

    func testShouldTakeBackACameraAReconnectPublishedAgainAfterItWasTurnedOff() async throws {
        let (camera, world) = make()
        try await camera.openPreview()
        try await camera.goOnAir()
        let track = world.published
        world.published = nil
        await camera.goOffAir()
        world.published = track
        camera.roomChanged(allowed: true)
        await settle()
        XCTAssertNil(world.published)
    }

    func testShouldNotLightTheCameraForAPreviewClosedBeforeItsTurn() async throws {
        let (camera, world) = make()
        world.publishing.close()
        let on = Task { try await camera.goOnAir() }
        await settle()
        let off = Task { await camera.goOffAir() }
        let preview = Task { try await camera.openPreview() }
        await settle()
        camera.closePreview()
        world.publishing.open()
        try await on.value
        await off.value
        try await preview.value
        await settle()
        XCTAssertTrue(world.live.isEmpty)
        XCTAssertEqual(world.made.count, 1)
    }

    func testShouldTakeTheCameraOffWhenTheRoomNoLongerAllowsIt() async throws {
        let (camera, world) = make()
        try await camera.goOnAir()
        camera.roomChanged(allowed: false)
        await settle()
        XCTAssertNil(world.published)
        XCTAssertTrue(world.live.isEmpty)
    }

    func testShouldOpenTheWayItLastLooked() async throws {
        let (camera, world) = make()
        try await camera.goOnAir()
        try await camera.flip()
        await camera.goOffAir()
        try await camera.openPreview()
        XCTAssertEqual(world.shown?.front, false)
    }

    func testShouldTellEachCallerAboutItsOwnFailure() async throws {
        let (camera, world) = make()
        world.refusesOpen = true
        await assertThrows { try await camera.openPreview() }
        await assertThrows { try await camera.goOnAir() }
        world.refusesOpen = false
        world.refusesPublish = true
        try await camera.openPreview()
        await assertThrows { try await camera.goOnAir() }
        XCTAssertNotNil(world.shown, "the preview survives")
        XCTAssertEqual(world.lost, 0)
    }

    func testShouldLeaveNothingBehindWhenTheRoomGoesInTheMiddleOfAStep() async {
        for gate in [\World.opening, \World.publishing] {
            let (camera, world) = make()
            world[keyPath: gate].close()
            let on = Task { try? await camera.goOnAir() }
            await settle()
            camera.leave()
            world[keyPath: gate].open()
            await on.value
            await settle()
            XCTAssertTrue(world.live.isEmpty)
            XCTAssertNil(world.published)
        }
    }

    /// The app's own photo screen needs the camera while a call has it.
    func testShouldLetGoOfTheCameraWhileItIsLentAndGoOnWhereItWas() async throws {
        let (camera, world) = make()
        try await camera.goOnAir()
        await camera.lend()
        XCTAssertTrue(world.live.isEmpty, "free before the other opens it")
        XCTAssertNil(world.published)
        XCTAssertTrue(camera.isPaused)
        try await camera.takeBack()
        XCTAssertTrue(world.live.first === world.published)
        XCTAssertFalse(camera.isPaused)
    }

    func testShouldNotLightACameraThatWasTurnedOffOrARoomThatWentWhileItWasLent() async throws {
        let (camera, world) = make()
        try await camera.goOnAir()
        await camera.lend()
        await camera.goOffAir()
        try await camera.takeBack()
        XCTAssertTrue(world.live.isEmpty)

        try await camera.goOnAir()
        await camera.lend()
        camera.roomChanged(allowed: false)
        try await camera.takeBack()
        XCTAssertTrue(world.live.isEmpty, "the right to it is gone")

        try await camera.goOnAir()
        await camera.lend()
        camera.leave()
        try await camera.takeBack()
        XCTAssertTrue(world.live.isEmpty)
    }

    func testShouldWaitWithACameraAskedForWhileItIsLent() async throws {
        let (camera, world) = make()
        await camera.lend()
        try await camera.goOnAir()
        XCTAssertTrue(world.live.isEmpty)
        XCTAssertTrue(camera.isPaused)
        try await camera.takeBack()
        XCTAssertNotNil(world.published)
    }

    func testShouldSayWhenTheCameraDoesNotComeBack() async throws {
        let (camera, world) = make()
        try await camera.goOnAir()
        await camera.lend()
        world.refusesOpen = true
        await assertThrows { try await camera.takeBack() }
        XCTAssertFalse(camera.isPaused)
    }

    func testShouldBeFreeWhenLendingItReturnsAlsoInTheMiddleOfAnOpen() async throws {
        let (camera, world) = make()
        world.opening.close()
        let on = Task { try await camera.goOnAir() }
        await settle()
        let lent = Task { await camera.lend(); return world.live.count }
        await settle()
        world.opening.open()
        let live = await lent.value
        XCTAssertEqual(live, 0)
        try await on.value
    }

    /// Anything, in any order, with the steps cut anywhere: afterwards the camera is what was last asked for.
    func testShouldEndWhereTheLastWishesPointAfterAnySequence() async {
        for seed in 0..<400 {
            var random = SeededRandom(state: UInt64(seed) &* 7919 &+ 1)
            let (camera, world) = make()
            var onAir = false, preview = false, lent = false
            for _ in 0..<12 {
                if Int.random(in: 0..<4, using: &random) == 0 { world.opening.close() }
                if Int.random(in: 0..<4, using: &random) == 0 { world.publishing.close() }
                switch Int.random(in: 0..<9, using: &random) {
                case 0, 1: onAir = true; Task { try? await camera.goOnAir() }
                case 2: onAir = false; Task { await camera.goOffAir() }
                case 3: preview = true; Task { try? await camera.openPreview() }
                case 4: preview = false; await Task.yield(); camera.closePreview()
                case 5: camera.roomChanged(allowed: true)
                case 7: lent = true; Task { await camera.lend() }
                case 8: lent = false; Task { try? await camera.takeBack() }
                default:
                    // A reconnect empties the room's list and fills it again.
                    guard let track = world.published else { break }
                    world.published = nil
                    camera.roomChanged(allowed: true)
                    await Task.yield()
                    if !track.freed, world.published == nil { world.published = track }
                    camera.roomChanged(allowed: true)
                }
                // Each wish is heard before the next one, as from the page.
                for _ in 0..<Int.random(in: 1..<8, using: &random) { await Task.yield() }
                if Bool.random(using: &random) { world.opening.open(); world.publishing.open() }
            }
            world.opening.open()
            world.publishing.open()
            await settle()
            await settle()
            XCTAssertEqual(world.published != nil, onAir && !lent, "seed \(seed) on the air")
            XCTAssertEqual(camera.isPaused, onAir && lent, "seed \(seed) paused")
            XCTAssertEqual(world.shown != nil, preview && !lent, "seed \(seed) preview")
            XCTAssertEqual(world.live.count, (onAir || preview) && !lent ? 1 : 0, "seed \(seed) captures")
            camera.leave()
            await settle()
            XCTAssertTrue(world.live.isEmpty, "seed \(seed) freed")
        }
    }

    private func assertThrows(_ work: () async throws -> Void, line: UInt = #line) async {
        do { try await work(); XCTFail("should have thrown", line: line) } catch {}
    }
}

private struct SeededRandom: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
        state = state &* 6364136223846793005 &+ 1442695040888963407
        return state ^ (state >> 29)
    }
}
