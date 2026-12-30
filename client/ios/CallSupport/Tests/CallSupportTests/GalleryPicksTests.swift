import XCTest
@testable import CallSupport

@MainActor
final class GalleryPicksTests: XCTestCase {
    private struct Unreadable: Error {}

    private final class World: GalleryPicksListener {
        var said = [String]()
        var files = Set<String>()
        var reads = [String: [CheckedContinuation<Void, Error>]]()
        lazy var picks = GalleryPicks<String>(listener: self, read: { [unowned self] source in
            try await withCheckedThrowingContinuation { self.reads[source, default: []].append($0) }
            self.files.insert("file-\(source)")
            return PickedFile(file: URL(fileURLWithPath: "/file-\(source)"), name: source, mimeType: "image/jpeg")
        }, discard: { [unowned self] in self.files.remove($0.file.lastPathComponent) })

        func mark(_ ids: String...) { picks.set(ids.map { ($0, $0) }) }
        func finish(_ id: String, with result: Result<Void, Error> = .success(())) { reads[id]?.removeFirst().resume(with: result) }
        func onPicking(_ id: String) { said.append("picking \(id)") }
        func onPicked(_ id: String, _ file: PickedFile) { said.append("picked \(id)") }
        func onFailed(_ id: String, _ error: Error) { said.append("failed \(id)") }
        func onUnpicked(_ id: String) { said.append("unpicked \(id)") }
    }

    private func settle() async { for _ in 0..<20 { await Task.yield() } }

    func testShouldTellOnlyWhatChangedAndBringEachFile() async {
        let world = World()
        world.mark("a")
        world.mark("a", "b")
        await settle()
        world.finish("b")
        world.finish("a")
        await settle()
        world.mark("b")
        XCTAssertEqual(world.said.prefix(2), ["picking a", "picking b"])
        XCTAssertEqual(Set(world.said.dropFirst(2).prefix(2)), ["picked a", "picked b"])
        XCTAssertEqual(world.said.last, "unpicked a")
    }

    func testShouldLeaveNoFileOfAMarkThatWentWhileItWasOnTheWay() async {
        let world = World()
        world.mark("a")
        await settle()
        world.mark()
        world.finish("a")
        await settle()
        XCTAssertEqual(world.said, ["picking a", "unpicked a"])
        XCTAssertEqual(world.files, [])
    }

    func testShouldKeepTheFileOfAnOldMarkFromPassingForTheNewOne() async {
        let world = World()
        world.mark("a")
        await settle()
        world.mark()
        world.mark("a")
        await settle()
        world.finish("a")
        await settle()
        XCTAssertEqual(world.said, ["picking a", "unpicked a", "picking a"])
        world.finish("a")
        await settle()
        XCTAssertEqual(world.said.last, "picked a")
    }

    func testShouldSayOnceWhatCouldNotBeRead() async {
        let world = World()
        world.mark("a")
        await settle()
        world.finish("a", with: .failure(Unreadable()))
        await settle()
        world.mark()
        XCTAssertEqual(world.said, ["picking a", "failed a"])
    }

    func testShouldSayNothingAfterThePanelWasClosed() async {
        let world = World()
        world.mark("a")
        await settle()
        world.picks.clear()
        world.finish("a")
        await settle()
        XCTAssertEqual(world.said, ["picking a"])
        XCTAssertEqual(world.files, [])
    }
}
