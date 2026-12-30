import CoreGraphics
import Foundation
import ImageIO

/// Makes a JPEG of a picture that the web view cannot open, HEIC above all. Upright, and nothing but the picture. The Android
/// half is shot/PictureJpeg.kt.
enum PictureJpeg {
    enum Failure: Error { case unreadable, notWritten }

    private static let quality = 0.95

    /// Leaves no file when it throws.
    static func write(_ source: URL, into folder: URL, maxPixels: Int) throws -> URL {
        guard let opened = CGImageSourceCreateWithURL(source as CFURL, nil),
              let facts = CGImageSourceCopyPropertiesAtIndex(opened, 0, nil) as? [CFString: Any],
              let width = facts[kCGImagePropertyPixelWidth] as? Int, let height = facts[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0 else { throw Failure.unreadable }
        let scale = min(1, (Double(maxPixels) / (Double(width) * Double(height))).squareRoot())
        // A thumbnail of the whole size: that is how ImageIO turns a picture upright.
        guard let picture = CGImageSourceCreateThumbnailAtIndex(opened, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: Int(Double(max(width, height)) * scale)
        ] as CFDictionary) else { throw Failure.unreadable }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appendingPathComponent("\(UUID().uuidString).jpg")
        guard let made = CGImageDestinationCreateWithURL(file as CFURL, "public.jpeg" as CFString, 1, nil) else { throw Failure.notWritten }
        CGImageDestinationAddImage(made, picture, [
            kCGImageDestinationLossyCompressionQuality: quality, kCGImageDestinationOptimizeColorForSharing: true
        ] as CFDictionary)
        guard CGImageDestinationFinalize(made) else {
            try? FileManager.default.removeItem(at: file)
            throw Failure.notWritten
        }
        return file
    }
}
