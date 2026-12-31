import XCTest
@testable import CallSupport

final class PickedCopiesTests: XCTestCase {
    private var caches: URL!
    private var copies: PickedCopies { PickedCopies(caches: caches) }

    override func setUpWithError() throws {
        caches = FileManager.default.temporaryDirectory.appendingPathComponent("caches of \(UUID().uuidString)")
        try FileManager.default.createDirectory(at: caches, withIntermediateDirectories: true)
    }

    override func tearDown() { try? FileManager.default.removeItem(at: caches) }

    private func file(_ folder: String, _ name: String = "a photo.heic") throws -> URL {
        let directory = caches.appendingPathComponent(folder)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appendingPathComponent(name)
        try Data([1]).write(to: file)
        return file
    }

    private func exists(_ url: URL) -> Bool { FileManager.default.fileExists(atPath: url.path) }

    func testShouldTakeACopyAwayWithItsFolderWhenGivenThePickersAddress() throws {
        let file = try file(UUID().uuidString)
        XCTAssertTrue(copies.discard(file.absoluteString))
        XCTAssertFalse(exists(file.deletingLastPathComponent()))
    }

    func testShouldTakeACopyAwayWhenGivenAPlainPath() throws {
        let file = try file(UUID().uuidString)
        XCTAssertTrue(copies.discard(file.path))
        XCTAssertFalse(exists(file))
    }

    func testShouldLeaveEverythingElseOfTheCacheAlone() throws {
        let shot = try file("shots"), web = try file("WebKit/\(UUID().uuidString)")
        XCTAssertFalse(copies.discard(shot.path))
        XCTAssertFalse(copies.discard(web.path))
        XCTAssertFalse(copies.discard(caches.path + "/\(UUID().uuidString)/../shots/a photo.heic"))
        XCTAssertTrue(exists(shot) && exists(web))
    }

    func testShouldSweepOnlyWhatThePickerLeft() async throws {
        let left = try file(UUID().uuidString), shot = try file("shots")
        await copies.sweep().value
        XCTAssertFalse(exists(left))
        XCTAssertTrue(exists(shot))
    }

    func testShouldLeaveWhatIsPickedAfterTheSweepBegan() async throws {
        _ = try file(UUID().uuidString)
        let sweep = copies.sweep()
        let picked = try file(UUID().uuidString)
        await sweep.value
        XCTAssertTrue(exists(picked))
    }
}
