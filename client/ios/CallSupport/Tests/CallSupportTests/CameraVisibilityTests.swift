import XCTest
@testable import CallSupport

@MainActor
final class CameraVisibilityTests: XCTestCase {
    private final class Camera: CameraPublication {
        var isMuted = false
        var supportsPicture = true
        var events: [String] = []
        var beforeChange: (() -> Void)?
        var fail = false

        func mute() async throws { try await change(true) }
        func unmute() async throws { try await change(false) }
        func stopCapture() async { events.append("stop") }

        private func change(_ muted: Bool) async throws {
            events.append(muted ? "mute" : "unmute")
            let hook = beforeChange
            beforeChange = nil
            hook?()
            await Task.yield()
            if fail { throw CancellationError() }
            isMuted = muted
        }
    }

    private let visibility = CameraVisibility()
    private let camera = Camera()

    private func update(foreground: Bool = false, picture: Bool = false,
                        unlocked: Bool = true, permitted: Bool = true) {
        visibility.update(camera, permitted: permitted, foreground: foreground, picture: picture, unlocked: unlocked)
    }

    func testVisiblePictureKeepsCameraUntilClosedOrSuspended() async {
        update(foreground: true)
        update(foreground: true, picture: true)
        update(picture: true)
        await visibility.settled()
        XCTAssertTrue(camera.events.isEmpty)
        update()
        await visibility.settled()
        XCTAssertTrue(camera.isMuted)
        update(foreground: true)
        await visibility.settled()
        XCTAssertEqual(camera.events, ["mute", "unmute"])
    }

    func testLatePictureStartWhilePauseInFlightAndLockDuringResume() async {
        camera.beforeChange = { self.update(picture: true) }
        update()
        await visibility.settled()
        XCTAssertEqual(camera.events, ["mute", "unmute"])
        update(picture: true, unlocked: false)
        await visibility.settled()
        XCTAssertTrue(camera.isMuted)
        camera.beforeChange = { self.update(picture: true, unlocked: false) }
        update(picture: true)
        await visibility.settled()
        XCTAssertTrue(camera.isMuted)
        XCTAssertEqual(camera.events.suffix(2), ["unmute", "mute"])
    }

    func testUnsupportedCameraWaitsForForeground() async {
        camera.supportsPicture = false
        update(picture: true)
        await visibility.settled()
        update(picture: true)
        await visibility.settled()
        XCTAssertEqual(camera.events, ["mute"])
        update(foreground: true)
        await visibility.settled()
        XCTAssertFalse(camera.isMuted)
    }

    func testNeverResumesManuallyMutedCameraOrRevokedPermission() async {
        camera.isMuted = true
        update()
        update(foreground: true)
        await visibility.settled()
        XCTAssertTrue(camera.events.isEmpty)
        camera.isMuted = false
        update()
        await visibility.settled()
        await visibility.beginManualChange()
        visibility.endManualChange()
        update(foreground: true)
        await visibility.settled()
        XCTAssertTrue(camera.isMuted)
        camera.isMuted = false
        update()
        await visibility.settled()
        update(permitted: false)
        update(foreground: true)
        await visibility.settled()
        XCTAssertEqual(camera.events, ["mute", "mute"])
    }

    func testRevocationDuringPauseNeedsExplicitEnableEvenAfterRegrant() async {
        camera.beforeChange = {
            self.update(permitted: false)
            self.update(foreground: true)
        }
        update()
        await visibility.settled()
        XCTAssertEqual(camera.events, ["mute"])
        await visibility.beginManualChange()
        camera.isMuted = false
        visibility.endManualChange()
        update(foreground: true)
        await visibility.settled()
        XCTAssertFalse(camera.isMuted)
    }

    func testDetachedResumeCannotActivateNextRoom() async {
        update()
        await visibility.settled()
        let next = Camera()
        next.isMuted = true
        camera.beforeChange = {
            self.visibility.detach()
            self.visibility.update(next, permitted: true, foreground: true, picture: false, unlocked: true)
        }
        update(picture: true)
        await visibility.settled()
        XCTAssertEqual(camera.events, ["mute", "unmute", "stop"])
        XCTAssertTrue(next.events.isEmpty)
    }

    func testFailedMuteStopsCaptureWithoutAnAutomaticRestart() async {
        camera.fail = true
        update()
        await visibility.settled()
        update(foreground: true)
        await visibility.settled()
        XCTAssertEqual(camera.events, ["mute", "stop"])
    }

    func testReportsACameraThatCouldNotComeBack() async {
        var lost = 0
        visibility.onLost = { lost += 1 }
        update()
        await visibility.settled()
        XCTAssertEqual(lost, 0)
        camera.fail = true
        update(foreground: true)
        await visibility.settled()
        XCTAssertEqual(lost, 1)
        XCTAssertEqual(camera.events, ["mute", "unmute", "stop"])
    }

    func testLeavesTheDecisionToAChangeTheUserIsMaking() async {
        var lost = 0
        visibility.onLost = { lost += 1 }
        update()
        await visibility.settled()
        camera.fail = true
        var change: Task<Void, Never>?
        camera.beforeChange = { change = Task { await self.visibility.beginManualChange() } }
        update(foreground: true)
        await visibility.settled()
        await change?.value
        XCTAssertEqual(camera.events, ["mute", "unmute", "stop"])
        XCTAssertEqual(lost, 0)
        visibility.endManualChange()
    }
}
