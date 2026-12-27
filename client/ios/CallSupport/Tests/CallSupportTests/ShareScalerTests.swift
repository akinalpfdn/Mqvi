import CoreVideo
import XCTest
@testable import CallSupport

final class ShareScalerTests: XCTestCase {
    /// Left half blue, right half red, with a green band over the top quarter.
    private func screen(_ width: Int, _ height: Int, format: OSType = kCVPixelFormatType_32BGRA) -> CVPixelBuffer {
        var buffer: CVPixelBuffer!
        CVPixelBufferCreate(nil, width, height, format, nil, &buffer)
        guard format == kCVPixelFormatType_32BGRA else { return buffer }
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        let row = CVPixelBufferGetBytesPerRow(buffer)
        let base = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
        for y in 0..<height {
            for x in 0..<width {
                let at = base + y * row + x * 4
                at[0] = x < width / 2 ? 255 : 0
                at[1] = y < height / 4 ? 255 : 0
                at[2] = x < width / 2 ? 0 : 255
                at[3] = 255
            }
        }
        return buffer
    }

    private func color(_ buffer: CVPixelBuffer, _ x: Int, _ y: Int) -> [UInt8] {
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        let at = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
            + y * CVPixelBufferGetBytesPerRow(buffer) + x * 4
        return [at[0], at[1], at[2]]
    }

    private func size(_ buffer: CVPixelBuffer) -> [Int] {
        [CVPixelBufferGetWidth(buffer), CVPixelBufferGetHeight(buffer)]
    }

    func testShouldScaleTheWholePictureKeepingItsShape() throws {
        let output = try XCTUnwrap(ShareScaler(shortSide: 720).scale(screen(1080, 2340)))
        XCTAssertEqual(size(output), [720, 1560])
        XCTAssertEqual(color(output, 100, 1000), [255, 0, 0])
        XCTAssertEqual(color(output, 620, 1000), [0, 0, 255])
        XCTAssertEqual(color(output, 100, 100), [255, 255, 0])
        XCTAssertEqual(color(output, 620, 1550), [0, 0, 255])
    }

    func testShouldFollowAScreenTurnedDuringTheShare() throws {
        let scaler = ShareScaler(shortSide: 720)
        XCTAssertEqual(size(try XCTUnwrap(scaler.scale(screen(1080, 2340)))), [720, 1560])
        XCTAssertEqual(size(try XCTUnwrap(scaler.scale(screen(2340, 1080)))), [1560, 720])
    }

    func testShouldLeaveASmallEnoughOrUnknownFrameAsItIs() {
        XCTAssertNil(ShareScaler(shortSide: 1080).scale(screen(886, 1920)))
        XCTAssertNil(ShareScaler(shortSide: 720).scale(screen(720, 1560)))
        XCTAssertNil(ShareScaler(shortSide: 720).scale(screen(1080, 2340, format: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange)))
    }

    func testShouldGiveTheEncoderEvenSizesAndNeverEnlarge() {
        XCTAssertTrue(ShareScaler.size(width: 1081, height: 2400, shortSide: 720) == (720, 1598))
        XCTAssertTrue(ShareScaler.size(width: 719, height: 1599, shortSide: 720) == (718, 1598))
    }
}
