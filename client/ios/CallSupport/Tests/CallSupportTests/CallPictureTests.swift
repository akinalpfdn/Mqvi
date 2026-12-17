import CoreGraphics
import XCTest
@testable import CallSupport

final class CallPictureTests: XCTestCase {
    private let clip = CGRect(x: 0, y: 0, width: 200, height: 300)
    private func tile(_ id: String, _ share: Bool = false, _ x: CGFloat = 0) -> CallPicture {
        CallPicture(id: id, share: share, frame: clip.offsetBy(dx: x, dy: 0), clip: clip, holes: [])
    }

    func testSelectsVisibleRemoteCameraUnlessWatchingVisibleShare() {
        let tiles = [tile("local"), tile("a", false, 10), tile("b", false, 90), tile("b", true, 150)]
        XCTAssertEqual(CallPicture.choose(tiles, local: "local", watched: [])?.id, "a")
        let share = CallPicture.choose(tiles, local: "local", watched: ["b"])
        XCTAssertEqual(share?.id, "b")
        XCTAssertEqual(share?.share, true)
    }

    func testNeverOffersLocalPreviewOffscreenOrCoveredVideo() {
        let covered = CallPicture(id: "remote", share: false, frame: clip, clip: clip, holes: [clip])
        XCTAssertNil(CallPicture.choose([tile("local"), covered, tile("other", true, 201)],
                                        local: "local", watched: ["other"]))
    }
}
