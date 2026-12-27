import XCTest
@testable import CallSupport

@MainActor
final class PreviewCaptureTests: XCTestCase {
    private struct NoCamera: Error {}
    private var started = 0
    private var stopped = [String]()
    private var shown: String?
    private var failures = 0
    private var refuses = false
    private var gate: CheckedContinuation<Void, Never>?
    private var waits = false

    private lazy var preview = PreviewCapture<String>(
        start: { [unowned self] _ in
            started += 1
            let name = "own\(started)"
            if waits { await withCheckedContinuation { gate = $0 } }
            if refuses { throw NoCamera() }
            return name
        },
        stop: { [unowned self] in stopped.append($0) },
        show: { [unowned self] in shown = $0 },
        failed: { [unowned self] in failures += 1 }
    )

    private func settle() async {
        for _ in 0..<20 { await Task.yield() }
    }

    func testShouldShowThePublishedCameraInsteadOfASecondCapture() async throws {
        try await preview.open(published: "room", front: true)
        XCTAssertEqual(shown, "room")
        XCTAssertEqual(started, 0)
    }

    func testShouldStartOneCaptureWhenTheRoomChangesWhileItOpens() async throws {
        waits = true
        let opening = Task { try await preview.open(published: nil, front: true) }
        await settle()
        preview.follow(published: nil, returns: false)
        await settle()
        gate?.resume()
        try await opening.value
        XCTAssertEqual(started, 1)
        XCTAssertEqual(shown, "own1")
    }

    func testShouldStopACaptureThatArrivesAfterItClosed() async {
        waits = true
        let opening = Task { try await preview.open(published: nil, front: true) }
        await settle()
        preview.close()
        gate?.resume()
        let result = await opening.result
        XCTAssertThrowsError(try result.get())
        XCTAssertEqual(stopped, ["own1"])
        XCTAssertNil(shown)
    }

    func testShouldNotStopThePreviewOpenedRightAfterAClose() async throws {
        try await preview.open(published: nil, front: true)
        preview.close()
        try await preview.open(published: nil, front: true)
        await settle()
        XCTAssertEqual(stopped, ["own1"])
        XCTAssertEqual(shown, "own2")
    }

    func testShouldCaptureItselfWhenThePublishedCameraGoesOff() async throws {
        try await preview.open(published: "room", front: true)
        preview.follow(published: nil, returns: false)
        await settle()
        XCTAssertEqual(shown, "own1")
        XCTAssertEqual(failures, 0)
    }

    func testShouldSaySoWhenThePictureCannotBeBroughtBack() async throws {
        try await preview.open(published: "room", front: true)
        refuses = true
        preview.follow(published: nil, returns: false)
        await settle()
        XCTAssertEqual(failures, 1)
    }

    func testShouldNotCallAClosedPreviewAFailure() async throws {
        try await preview.open(published: "room", front: true)
        waits = true
        preview.follow(published: nil, returns: false)
        await settle()
        preview.close()
        gate?.resume()
        await settle()
        XCTAssertEqual(failures, 0)
    }

    /// Leaving the app pauses the room's camera; nothing could be captured then.
    func testShouldWaitForACameraTheRoomOnlyPaused() async throws {
        try await preview.open(published: "room", front: true)
        preview.follow(published: nil, returns: true)
        await settle()
        XCTAssertEqual(started, 0)
        XCTAssertNil(shown)
        preview.follow(published: "room", returns: false)
        XCTAssertEqual(shown, "room")
        XCTAssertEqual(failures, 0)
    }

    func testShouldCaptureItselfWhenThePausedCameraDoesNotComeBack() async throws {
        try await preview.open(published: "room", front: true)
        preview.follow(published: nil, returns: true)
        preview.follow(published: nil, returns: false)
        await settle()
        XCTAssertEqual(started, 1)
        XCTAssertEqual(shown, "own1")
    }
}
