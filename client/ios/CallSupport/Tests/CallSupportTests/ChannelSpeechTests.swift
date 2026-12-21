import XCTest
@testable import CallSupport

@MainActor
final class ChannelSpeechTests: XCTestCase {
    func testMissingStopCallbackEndsSamplingAndAllowsANewEdge() async {
        for stopped in [
            ChannelSpeech.Sample(connected: false, speaking: true, publishing: true, foreground: false),
            .init(connected: true, speaking: false, publishing: true, foreground: false),
            .init(connected: true, speaking: true, publishing: false, foreground: false)
        ] {
            let speech = ChannelSpeech(interval: 0)
            let sampled = expectation(description: "rechecked local speaker")
            var reports = 0
            var samples = 0
            speech.start(sample: {
                samples += 1
                switch samples {
                case 1: return .init(connected: true, speaking: true, publishing: true, foreground: true)
                case 2, 3: return .init(connected: true, speaking: true, publishing: true, foreground: false)
                case 4: sampled.fulfill(); return stopped
                default: XCTFail("continued after the speaker stopped"); return .stopped
                }
            }, report: { reports += 1 })
            await fulfillment(of: [sampled], timeout: 1)
            XCTAssertEqual(reports, 2)
            let fresh = expectation(description: "new speaker edge")
            speech.start(sample: { .background }, report: { speech.stop(); fresh.fulfill() })
            await fulfillment(of: [fresh], timeout: 1)
        }
    }

    func testReconnectCancelsOldSpeakerBeforeAnotherRoomCanReport() async {
        let speech = ChannelSpeech()
        let fresh = expectation(description: "only current speaker")
        speech.start(sample: { .background }, report: { XCTFail("old room") })
        speech.stop()
        speech.start(sample: { .background }, report: { fresh.fulfill() })
        speech.start(sample: { .background }, report: { XCTFail("duplicate") })
        await fulfillment(of: [fresh], timeout: 1)
        speech.stop()
    }
}
