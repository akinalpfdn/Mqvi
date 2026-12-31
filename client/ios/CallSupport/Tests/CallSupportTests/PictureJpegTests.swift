import ImageIO
import XCTest
@testable import CallSupport

final class PictureJpegTests: XCTestCase {
    private var folder: URL!

    override func setUpWithError() throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    override func tearDown() { try? FileManager.default.removeItem(at: folder) }

    /// Lying in the file, red on its left half, and marked to be turned a quarter clockwise: taken at a place.
    private func heic() throws -> URL {
        let context = CGContext(data: nil, width: 400, height: 200, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.setFillColor(red: 0, green: 0, blue: 1, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: 400, height: 200))
        context.setFillColor(red: 1, green: 0, blue: 0, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: 200, height: 200))
        let file = folder.appendingPathComponent("a.heic")
        let made = try XCTUnwrap(CGImageDestinationCreateWithURL(file as CFURL, "public.heic" as CFString, 1, nil))
        CGImageDestinationAddImage(made, context.makeImage()!, [
            kCGImagePropertyOrientation: 6,
            kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 41.0, kCGImagePropertyGPSLatitudeRef: "N"]
        ] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(made))
        return file
    }

    private func open(_ file: URL) throws -> (image: CGImage, facts: [CFString: Any]) {
        let source = try XCTUnwrap(CGImageSourceCreateWithURL(file as CFURL, nil))
        XCTAssertEqual(CGImageSourceGetType(source) as String?, "public.jpeg")
        return (try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil)), CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] ?? [:])
    }

    func testShouldBringItUprightWithoutThePlace() throws {
        let (image, facts) = try open(PictureJpeg.write(heic(), into: folder.appendingPathComponent("shots"), maxPixels: 16_000_000))
        XCTAssertEqual([image.width, image.height], [200, 400])
        XCTAssertNil(facts[kCGImagePropertyGPSDictionary])
        XCTAssertTrue([nil, 1].contains(facts[kCGImagePropertyOrientation] as? Int))
        // What lay on the left is on top now.
        let context = CGContext(data: nil, width: 200, height: 400, bitsPerComponent: 8, bytesPerRow: 800, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.draw(image, in: CGRect(x: 0, y: 0, width: 200, height: 400))
        let bytes = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        let top = (100 * 800) + 400, bottom = (300 * 800) + 400
        XCTAssertGreaterThan(bytes[top], 200)
        XCTAssertGreaterThan(bytes[bottom + 2], 200)
    }

    func testShouldStayWithinThePixelsAskedFor() throws {
        let (image, _) = try open(PictureJpeg.write(heic(), into: folder, maxPixels: 20_000))
        XCTAssertLessThanOrEqual(image.width * image.height, 20_000)
        XCTAssertEqual(Double(image.height) / Double(image.width), 2, accuracy: 0.05)
    }

    func testShouldRefuseWhatIsNoPicture() throws {
        let file = folder.appendingPathComponent("a.heic")
        try Data("no picture".utf8).write(to: file)
        XCTAssertThrowsError(try PictureJpeg.write(file, into: folder, maxPixels: 100))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path), ["a.heic"])
    }
}
