import XCTest
@testable import CallSupport

@MainActor
final class ShotCameraTests: XCTestCase {
    private final class Capture {
        var front: Bool
        var freed = false
        init(front: Bool) { self.front = front }
    }

    private struct Refused: Error {}

    /// Holds a step until it is opened.
    @MainActor
    private final class Gate {
        private var waiting = [CheckedContinuation<Void, Never>]()
        private var isClosed = false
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

    /// A phone and a call that behave like the real ones, and that fail the test on any misuse.
    private final class World: ShotCameraDevice, ShotCameraCall, ShotCameraListener {
        var made = [Capture]()
        let opening = Gate(), taking = Gate(), givingBack = Gate()
        var refusesNext = false, refusesOpen = false, refusesTurn = false, refusesCall = false
        var lent = false
        var files = 0
        var kept = [(shot: Shot?, ending: Ending)]()
        var ready: Lens?
        var failures = 0
        var recording: (@MainActor (Shot?, Ending) -> Void)?
        /// The file takes its time to be whole.
        var finishesLate = false
        var isBusy = false
        var live: [Capture] { made.filter { !$0.freed } }

        func open(front: Bool) async throws -> Capture {
            XCTAssertTrue(lent, "opened while the call has the camera")
            await opening.pass()
            if refusesOpen || refusesNext {
                refusesNext = false
                throw Refused()
            }
            XCTAssertEqual(live.count, 0, "two captures of one camera")
            made.append(Capture(front: front))
            return made.last!
        }

        func turn(_ camera: Capture, front: Bool) async throws {
            XCTAssertFalse(isBusy, "turned under a photo")
            await Task.yield()
            if camera.freed || refusesTurn { throw Refused() }
            camera.front = front
        }

        func free(_ camera: Capture) async {
            XCTAssertFalse(camera.freed, "freed twice")
            XCTAssertFalse(isBusy, "freed under a photo")
            XCTAssertNil(recording, "freed under a recording")
            await Task.yield()
            camera.freed = true
        }

        func lens(_ camera: Capture) -> Lens {
            Lens(front: camera.front, canTurn: true, hasFlash: !camera.front, minZoom: 1, maxZoom: 8)
        }

        func take(_ camera: Capture) async throws -> Shot {
            isBusy = true
            await taking.pass()
            isBusy = false
            if camera.freed { throw Refused() }
            files += 1
            return Shot(file: URL(fileURLWithPath: "/photo"), width: 1080, height: 1920)
        }

        func record(_ camera: Capture, sound: Bool, maxBytes: Int64, ended: @escaping @MainActor (Shot?, Ending) -> Void) async throws {
            await Task.yield()
            files += 1
            recording = ended
        }

        func stopRecording(_ camera: Capture) { if !finishesLate { end(.asked) } }

        func end(_ ending: Ending, playable: Bool = true) {
            guard let ended = recording else { return }
            recording = nil
            if !playable { files -= 1 }
            ended(playable ? Shot(file: URL(fileURLWithPath: "/video"), width: 1080, height: 1920, durationMs: 1000) : nil, ending)
        }

        func discard(_ shot: Shot) { files -= 1 }
        func lend() async { lent = true }

        func takeBack() async throws {
            XCTAssertTrue(live.isEmpty, "given back while it is held")
            await givingBack.pass()
            lent = false
            if refusesCall { throw Refused() }
        }

        func onReady(_ lens: Lens) { ready = lens }
        func onFailed() { failures += 1 }
        func onRecorded(_ shot: Shot?, _ ending: Ending) { kept.append((shot, ending)) }
    }

    private func make() -> (ShotCamera<World>, World) {
        let world = World()
        return (ShotCamera(device: world, call: world, listener: world), world)
    }

    private func settle() async {
        for _ in 0..<80 { await Task.yield() }
    }

    func testShouldTakeTheCameraFromTheCallAndGiveItBackWhenItIsFreeAgain() async throws {
        let (camera, world) = make()
        try await camera.open(front: false, visible: true)
        XCTAssertTrue(world.lent)
        XCTAssertEqual(world.live.count, 1)
        try await camera.close()
        XCTAssertTrue(world.live.isEmpty)
        XCTAssertFalse(world.lent)
    }

    func testShouldSayWhenTheCallDoesNotGetItsCameraBackOnce() async throws {
        let (camera, world) = make()
        try await camera.open(front: false, visible: true)
        world.refusesCall = true
        await assertThrows { try await camera.close() }
        try await camera.close()
    }

    func testShouldNotOpenForAScreenThatWentWhileTheUserWasAsked() async throws {
        let (camera, world) = make()
        let question = Gate()
        question.close()
        var isShown = false
        let opening = Task { try await camera.open(front: false, visible: true, admit: { await question.pass() }, show: { isShown = true }) }
        await settle()
        try await camera.close()
        question.open()
        let result = await opening.result
        XCTAssertThrowsError(try result.get())
        XCTAssertTrue(world.made.isEmpty)
        XCTAssertFalse(world.lent)
        XCTAssertFalse(isShown)
    }

    func testShouldOpenOnlyForTheLastOfTwoThatAsked() async throws {
        let (camera, world) = make()
        let question = Gate()
        question.close()
        let first = Task { try await camera.open(front: false, visible: true, admit: { await question.pass() }) }
        await settle()
        try await camera.close()
        let second = Task { try await camera.open(front: true, visible: true, admit: { await question.pass() }) }
        await settle()
        question.open()
        let results = (await first.result, await second.result)
        XCTAssertThrowsError(try results.0.get())
        XCTAssertNoThrow(try results.1.get())
        XCTAssertEqual(world.live.map(\.front), [true])
    }

    func testShouldLeaveNothingOpenWhenItIsClosedWhileOpening() async throws {
        let (camera, world) = make()
        world.opening.close()
        let opening = Task { try await camera.open(front: false, visible: true) }
        await settle()
        let closing = Task { try await camera.close() }
        await settle()
        world.opening.open()
        try await closing.value
        try await opening.value
        XCTAssertTrue(world.live.isEmpty)
        XCTAssertFalse(world.lent)
        XCTAssertNil(world.ready, "a closing screen hears nothing more")
    }

    func testShouldHearACloseThatComesWhileTheCallStillGetsItsCameraBack() async throws {
        let (camera, world) = make()
        try await camera.open(front: false, visible: true)
        world.givingBack.close()
        let first = Task { try await camera.close() }
        await settle()
        let opening = Task { try await camera.open(front: false, visible: true) }
        await Task.yield()
        let second = Task { try await camera.close() }
        await settle()
        world.givingBack.open()
        _ = await (first.result, opening.result, second.result)
        await settle()
        XCTAssertTrue(world.live.isEmpty, "a camera without a screen")
        XCTAssertFalse(world.lent)
    }

    func testShouldLeaveTheCameraToTheCallForAScreenThatOpensBehindTheApp() async throws {
        let (camera, world) = make()
        try await camera.open(front: false, visible: false)
        XCTAssertTrue(world.made.isEmpty)
        XCTAssertFalse(world.lent)
        await camera.setVisible(true)
        XCTAssertEqual(world.live.count, 1)
    }

    func testShouldOpenACameraOfItsOwnForAScreenThatComesWhileTheLastOneIsBusy() async throws {
        let (camera, world) = make()
        try await camera.open(front: false, visible: true)
        world.taking.close()
        let photo = Task { try await camera.take() }
        await settle()
        let closing = Task { try await camera.close() }
        await settle()
        world.ready = nil
        let opening = Task { try await camera.open(front: false, visible: true) }
        await settle()
        world.taking.open()
        try await opening.value
        try await closing.value
        await assertThrows { _ = try await photo.value }
        XCTAssertNotNil(world.ready, "the new screen has to hear of its camera")
        XCTAssertEqual(world.made.count, 2)
        XCTAssertEqual(world.live.count, 1)
        XCTAssertEqual(world.files, 0, "the photo was the closed screen's")
    }

    func testShouldNotBlameTheNextScreenForACameraThatDidNotOpenForTheLast() async throws {
        let (camera, world) = make()
        world.opening.close()
        world.refusesNext = true
        let first = Task { try await camera.open(front: false, visible: true) }
        await settle()
        let closing = Task { try await camera.close() }
        await settle()
        let second = Task { try await camera.open(front: true, visible: true) }
        await settle()
        world.opening.open()
        _ = await (first.result, closing.result)
        try await second.value
        XCTAssertEqual(world.failures, 0)
        XCTAssertEqual(world.live.map(\.front), [true])
    }

    func testShouldNotGoOnWithTheRecordingOfAClosedScreenInTheNextOne() async throws {
        let (camera, world) = make()
        try await camera.open(front: false, visible: true)
        try await camera.startRecording(sound: true, maxBytes: 1)
        world.taking.close()
        let photo = Task { try? await camera.take() }
        await settle()
        let closing = Task { try await camera.close() }
        await settle()
        let opening = Task { try await camera.open(front: false, visible: true) }
        await settle()
        world.taking.open()
        _ = await photo.value
        try await opening.value
        try await closing.value
        XCTAssertNil(world.recording)
        XCTAssertTrue(world.kept.isEmpty)
        XCTAssertEqual(world.files, 0)
        XCTAssertEqual(world.live.count, 1)
    }

    func testShouldLetTheCameraGoInTheBackgroundAndOpenItAgainTheSameWay() async throws {
        let (camera, world) = make()
        try await camera.open(front: true, visible: true)
        await camera.setVisible(false)
        XCTAssertTrue(world.live.isEmpty)
        XCTAssertTrue(world.lent, "the call does not light its camera behind the screen")
        await camera.setVisible(true)
        XCTAssertEqual(world.live.first?.front, true)
    }

    func testShouldKeepARecordingThatTheBackgroundCutsAndDropOneTheUserCloses() async throws {
        let (camera, world) = make()
        try await camera.open(front: false, visible: true)
        try await camera.startRecording(sound: true, maxBytes: 1)
        await camera.setVisible(false)
        XCTAssertEqual(world.kept.count, 1)
        XCTAssertEqual(world.files, 1)

        await camera.setVisible(true)
        try await camera.startRecording(sound: true, maxBytes: 1)
        try await camera.close()
        XCTAssertEqual(world.kept.count, 1, "nothing new to the page")
        XCTAssertEqual(world.files, 1, "its file is gone")
    }

    func testShouldFreeTheCameraOnlyOnceTheRecordingIsWhole() async throws {
        let (camera, world) = make()
        try await camera.open(front: false, visible: true)
        try await camera.startRecording(sound: true, maxBytes: 1)
        world.finishesLate = true
        let hiding = Task { await camera.setVisible(false) }
        await settle()
        XCTAssertEqual(world.live.count, 1)
        world.end(.asked)
        await hiding.value
        XCTAssertTrue(world.live.isEmpty)
    }

    func testShouldFinishAPhotoBeforeTurningAndDropItWhenTheScreenCloses() async throws {
        let (camera, world) = make()
        try await camera.open(front: false, visible: true)
        world.taking.close()
        let photo = Task { try await camera.take() }
        await settle()
        let turned = Task { try await camera.turn(front: true) }
        await settle()
        XCTAssertEqual(world.live.first?.front, false)
        world.taking.open()
        _ = try await photo.value
        try await turned.value
        XCTAssertEqual(world.live.first?.front, true)

        world.taking.close()
        let late = Task { try await camera.take() }
        await settle()
        let closing = Task { try await camera.close() }
        await settle()
        world.taking.open()
        await assertThrows { _ = try await late.value }
        try await closing.value
        XCTAssertEqual(world.files, 1, "only the first is left")
    }

    func testShouldTurnWhileRecordingAndWaitWithAChangedBox() async throws {
        let (camera, world) = make()
        try await camera.open(front: false, visible: true)
        try await camera.startRecording(sound: true, maxBytes: 1)
        try await camera.turn(front: true)
        XCTAssertEqual(world.live.first?.front, true)
        XCTAssertNotNil(world.recording, "the same recording goes on")
        world.refusesTurn = true
        camera.reshape()
        await settle()
        XCTAssertEqual(world.failures, 0, "not under a recording")
        world.refusesTurn = false
        world.end(.size)
        await settle()
        XCTAssertEqual(world.kept.map(\.ending), [.size])
        XCTAssertEqual(world.live.count, 1)
    }

    func testShouldFallBackToTheSideThatWorkedWhenTheOtherDoesNotOpen() async throws {
        let (camera, world) = make()
        try await camera.open(front: false, visible: true)
        world.refusesTurn = true
        await assertThrows { try await camera.turn(front: true) }
        XCTAssertEqual(world.failures, 1)
        XCTAssertTrue(world.live.isEmpty)
        try await camera.open(front: false, visible: true)
        XCTAssertEqual(world.live.first?.front, false)
    }

    /// Anything, in any order, with the steps cut anywhere: afterwards the camera is what was last asked for.
    func testShouldEndWhereTheLastWishesPointAfterAnySequence() async {
        for seed in 0..<400 {
            var random = SeededNumbers(state: UInt64(seed) &* 6007 &+ 3)
            let (camera, world) = make()
            var open = false, visible = true, front = false
            let photos = Counter()
            for _ in 0..<14 {
                if Int.random(in: 0..<4, using: &random) == 0 { world.opening.close() }
                if Int.random(in: 0..<4, using: &random) == 0 { world.taking.close() }
                switch Int.random(in: 0..<9, using: &random) {
                case 0, 1:
                    open = true
                    front = Bool.random(using: &random)
                    let side = front, isVisible = visible
                    Task { try? await camera.open(front: side, visible: isVisible) }
                case 2: open = false; Task { try? await camera.close() }
                case 3: visible = false; Task { await camera.setVisible(false) }
                case 4: visible = true; Task { await camera.setVisible(true) }
                case 5:
                    guard open else { break }
                    front.toggle()
                    let side = front
                    Task { try? await camera.turn(front: side) }
                case 6: Task { if (try? await camera.take()) != nil { photos.count += 1 } }
                case 7: Task { try? await camera.startRecording(sound: true, maxBytes: 1) }
                default:
                    if Bool.random(using: &random) { camera.stopRecording() } else { world.end(.size, playable: Bool.random(using: &random)) }
                }
                // Each wish is heard before the next one, as from the page.
                for _ in 0..<Int.random(in: 1..<8, using: &random) { await Task.yield() }
                if Bool.random(using: &random) { world.opening.open(); world.taking.open() }
            }
            world.opening.open()
            world.taking.open()
            await settle()
            await settle()
            XCTAssertEqual(world.live.count, open && visible ? 1 : 0, "seed \(seed) captures")
            if let live = world.live.first { XCTAssertEqual(live.front, front, "seed \(seed) side") }
            // Asked for behind the screen, it is not taken from the call yet.
            if visible || !open { XCTAssertEqual(world.lent, open, "seed \(seed) call") }
            try? await camera.close()
            await settle()
            XCTAssertTrue(world.live.isEmpty && !world.lent && world.recording == nil, "seed \(seed) freed")
            XCTAssertEqual(world.files, photos.count + world.kept.filter { $0.shot != nil }.count, "seed \(seed) files")
        }
    }

    @MainActor private final class Counter { var count = 0 }

    private func assertThrows(_ work: () async throws -> Void, line: UInt = #line) async {
        do { try await work(); XCTFail("should have thrown", line: line) } catch {}
    }
}

private struct SeededNumbers: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
        state = state &* 6364136223846793005 &+ 1442695040888963407
        return state ^ (state >> 29)
    }
}
