import CoreImage
import XCTest
@testable import CallSupport

/// The person is the left half of an upright picture, 320x180 or turned.
private final class HalfMask: PersonSegmenting {
    var finds = true
    func mask(of frame: CVPixelBuffer, orientation: CGImagePropertyOrientation) -> CVPixelBuffer? {
        guard finds else { return nil }
        let turned = orientation == .left || orientation == .right
        let width = turned ? 90 : 160, height = turned ? 160 : 90
        return makeBuffer(width: width, height: height, format: kCVPixelFormatType_OneComponent8) { x, _ in
            [x < width / 2 ? 255 : 0]
        }
    }
}

private func makeBuffer(width: Int, height: Int, format: OSType, pixel: (Int, Int) -> [UInt8]) -> CVPixelBuffer {
    var buffer: CVPixelBuffer?
    CVPixelBufferCreate(nil, width, height, format, nil, &buffer)
    CVPixelBufferLockBaseAddress(buffer!, [])
    let base = CVPixelBufferGetBaseAddress(buffer!)!.assumingMemoryBound(to: UInt8.self)
    let row = CVPixelBufferGetBytesPerRow(buffer!)
    for y in 0..<height {
        for x in 0..<width {
            let bytes = pixel(x, y)
            for (i, byte) in bytes.enumerated() { base[y * row + x * bytes.count + i] = byte }
        }
    }
    CVPixelBufferUnlockBaseAddress(buffer!, [])
    return buffer!
}

/// Blue, green, red at a point counted from the top left.
private func color(_ buffer: CVPixelBuffer, _ x: Int, _ y: Int) -> [Int] {
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    let base = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
    let at = y * CVPixelBufferGetBytesPerRow(buffer) + x * 4
    return (0..<3).map { Int(base[at + $0]) }
}

private func assertColor(_ got: [Int], _ want: [Int], within: Int = 6, _ note: String = "", line: UInt = #line) {
    XCTAssertTrue(zip(got, want).allSatisfy { abs($0 - $1) <= within }, "\(note) got \(got), want \(want)", line: line)
}

final class BackgroundCompositorTests: XCTestCase {
    private let red: [UInt8] = [40, 40, 200, 255]
    private let gray: [UInt8] = [120, 120, 120, 255]
    private let green = CIImage(color: CIColor(red: 0, green: 1, blue: 0)).cropped(to: CGRect(x: 0, y: 0, width: 160, height: 90))
    private let blue = CIImage(color: CIColor(red: 0, green: 0, blue: 1)).cropped(to: CGRect(x: 0, y: 0, width: 90, height: 160))

    private func compositors(_ segmenter: PersonSegmenting) -> [BackgroundCompositor] {
        [CompositorPower.graphics, .processor].compactMap { BackgroundCompositor(power: $0, segmenter: segmenter) }
    }

    func testShouldAnswerNothingWhenThePersonCannotBeFound() {
        let segmenter = HalfMask()
        segmenter.finds = false
        let frame = makeBuffer(width: 320, height: 180, format: kCVPixelFormatType_32BGRA) { _, _ in self.gray }
        for compositor in compositors(segmenter) {
            XCTAssertNil(compositor.compose(frame, orientation: .up, over: .blur))
        }
    }

    func testShouldKeepThePersonAndReplaceTheRoom() {
        let frame = makeBuffer(width: 320, height: 180, format: kCVPixelFormatType_32BGRA) { x, _ in x < 160 ? self.red : self.gray }
        for compositor in compositors(HalfMask()) {
            let out = compositor.compose(frame, orientation: .up, over: .image(landscape: green, portrait: blue))!
            assertColor(color(out, 60, 90), [40, 40, 200], "person")
            assertColor(color(out, 260, 90), [0, 255, 0], "room")
        }
    }

    /// The camera's picture lies on its side while the phone is upright, and has to go out that way.
    func testShouldUseThePortraitRoomAndKeepTheFramesOwnLayoutWhenThePhoneIsUpright() {
        // Turned clockwise, the frame's bottom half becomes the upright left half.
        let right = makeBuffer(width: 320, height: 180, format: kCVPixelFormatType_32BGRA) { _, y in y >= 90 ? self.red : self.gray }
        let left = makeBuffer(width: 320, height: 180, format: kCVPixelFormatType_32BGRA) { _, y in y < 90 ? self.red : self.gray }
        for compositor in compositors(HalfMask()) {
            for (frame, orientation, person, room) in [(right, CGImagePropertyOrientation.right, 150, 30), (left, .left, 30, 150)] {
                let out = compositor.compose(frame, orientation: orientation, over: .image(landscape: green, portrait: blue))!
                XCTAssertEqual(CVPixelBufferGetWidth(out), 320)
                XCTAssertEqual(CVPixelBufferGetHeight(out), 180)
                assertColor(color(out, 160, person), [40, 40, 200], "person \(orientation.rawValue)")
                assertColor(color(out, 160, room), [255, 0, 0], "room \(orientation.rawValue)")
            }
        }
    }

    func testShouldBlurTheRoomWithoutSpreadingThePersonIntoIt() {
        let frame = makeBuffer(width: 320, height: 180, format: kCVPixelFormatType_32BGRA) { x, y in
            x < 160 ? self.red : (y / 4 % 2 == 0 ? [0, 0, 0, 255] : [240, 240, 240, 255])
        }
        for compositor in compositors(HalfMask()) {
            let out = compositor.compose(frame, orientation: .up, over: .blur)!
            let stripes = (60..<120).map { color(out, 260, $0)[1] }
            XCTAssertLessThan(stripes.max()! - stripes.min()!, 90, "stripes 4 pixels wide must melt into each other")
            let edge = color(out, 168, 90)
            XCTAssertLessThan(edge[2] - edge[1], 30, "red glows out of the person: \(edge)")
        }
    }

    func testShouldKeepAnEvenRoomEvenRightUpToThePerson() {
        let frame = makeBuffer(width: 320, height: 180, format: kCVPixelFormatType_32BGRA) { x, _ in x < 160 ? self.red : self.gray }
        for compositor in compositors(HalfMask()) {
            let out = compositor.compose(frame, orientation: .up, over: .blur)!
            for x in [164, 170, 180, 300] { assertColor(color(out, x, 90), [120, 120, 120], within: 12, "at \(x)") }
        }
    }

    func testShouldNotReuseABufferTheEncoderMayStillRead() {
        let frame = makeBuffer(width: 320, height: 180, format: kCVPixelFormatType_32BGRA) { _, _ in self.gray }
        for compositor in compositors(HalfMask()) {
            let first = compositor.compose(frame, orientation: .up, over: .blur)
            let second = compositor.compose(frame, orientation: .up, over: .blur)
            XCTAssertFalse(first === second)
        }
    }

    func testShouldReadTheRotationOfAFrame() {
        XCTAssertEqual([0, 90, 180, 270, 45].map { CGImagePropertyOrientation(rotation: $0) }, [.up, .right, .down, .left, nil])
    }
}
