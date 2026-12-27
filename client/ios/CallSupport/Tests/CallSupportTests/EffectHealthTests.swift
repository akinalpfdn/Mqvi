import XCTest
@testable import CallSupport

final class EffectHealthTests: XCTestCase {
    /// Feeds frames at `fps` and returns what was reported, with its time.
    private func run(_ health: inout EffectHealth, from: Double = 0, seconds: Double, fps: Double = 30,
                     succeeded: Bool = true, tookMs: Double = 10, timed: Bool = true) -> [EffectHealth.Event] {
        stride(from: from, through: from + seconds, by: 1 / fps).compactMap {
            health.frame(succeeded: succeeded, tookMs: tookMs, now: $0, timed: timed)
        }
    }

    func testShouldStayQuietWhenPicturesComeOutQuickly() {
        var health = EffectHealth()
        XCTAssertEqual(run(&health, seconds: 60), [])
    }

    func testShouldForgiveAShortInterruption() {
        var health = EffectHealth()
        XCTAssertEqual(run(&health, seconds: 2, succeeded: false), [])
        XCTAssertEqual(run(&health, from: 2.1, seconds: 1), [])
        XCTAssertEqual(run(&health, from: 3.2, seconds: 2, succeeded: false), [])
    }

    func testShouldFailWhenNoPictureComesOutForAWhile() {
        var health = EffectHealth()
        XCTAssertEqual(run(&health, seconds: 3.1, succeeded: false), [.failed])
    }

    func testShouldNotCountTheTimeACameraWasPaused() {
        var health = EffectHealth()
        XCTAssertEqual(run(&health, seconds: 1, succeeded: false), [])
        XCTAssertEqual(run(&health, from: 60, seconds: 2, succeeded: false), [])
    }

    func testShouldSayOnceThatTheDeviceIsTooSlow() {
        var health = EffectHealth()
        XCTAssertEqual(run(&health, seconds: 60, fps: 14, tookMs: 70), [.slow(averageMs: 70)])
    }

    func testShouldNotTimePicturesMadeInTheBackground() {
        var health = EffectHealth()
        XCTAssertEqual(run(&health, seconds: 60, fps: 8, tookMs: 120, timed: false), [])
    }
}
