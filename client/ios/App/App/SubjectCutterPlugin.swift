import Capacitor
import CoreImage
import Foundation
import UIKit
import Vision

/// Clears everything around the subject of a picture, for making stickers.
///
/// The iOS half of SubjectCutterPlugin.kt — same plugin name, methods, shapes and codes, because one JS caller
/// (native/subjectCutter.ts) drives both. Vision has it from iOS 17; on an older one the app does not offer it.
@objc(SubjectCutterPlugin)
public class SubjectCutterPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SubjectCutterPlugin"
    public let jsName = "SubjectCutter"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "availability", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cut", returnType: CAPPluginReturnPromise)
    ]

    /// One at a time: each holds the picture several times over in memory.
    private static let queue = DispatchQueue(label: "net.mqvi.subject-cutter", qos: .userInitiated)

    @objc func availability(_ call: CAPPluginCall) {
        if #available(iOS 17.0, *) {
            call.resolve(["state": "ready"])
        } else {
            call.resolve(["state": "unsupported"])
        }
    }

    /// Base64 of an upright picture in, base64 PNG of the same size out.
    @objc func cut(_ call: CAPPluginCall) {
        guard #available(iOS 17.0, *) else {
            call.reject("needs iOS 17", "failed")
            return
        }
        guard let encoded = call.getString("image"), let data = Data(base64Encoded: encoded) else {
            call.reject("image is required", "failed")
            return
        }
        Self.queue.async {
            autoreleasepool {
                do {
                    guard let source = UIImage(data: data)?.cgImage else {
                        call.reject("image could not be decoded", "failed")
                        return
                    }
                    guard let png = try Self.subject(of: source) else {
                        call.reject("no subject", "none")
                        return
                    }
                    call.resolve(["image": png.base64EncodedString()])
                } catch {
                    call.reject("cutting failed: \(error.localizedDescription)", "failed", error)
                }
            }
        }
    }

    /// Nil when Vision sees nothing that stands out.
    @available(iOS 17.0, *)
    private static func subject(of source: CGImage) throws -> Data? {
        let request = VNGenerateForegroundInstanceMaskRequest()
        let handler = VNImageRequestHandler(cgImage: source)
        try handler.perform([request])
        guard let found = request.results?.first, !found.allInstances.isEmpty else { return nil }
        // Not cropped: the caller places the result over the picture it sent.
        let buffer = try found.generateMaskedImage(
            ofInstances: found.allInstances, from: handler, croppedToInstancesExtent: false)
        let image = CIImage(cvPixelBuffer: buffer)
        guard let rendered = CIContext().createCGImage(image, from: image.extent),
              let png = UIImage(cgImage: rendered).pngData() else {
            throw CocoaError(.fileWriteUnknown)
        }
        return png
    }
}
