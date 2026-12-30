import AVFoundation
import Capacitor
import CoreImage
import UIKit

/// The page's side of the video editor (client/src/native/videoEdit.ts), translated and nothing more. Finished videos go into
/// the folder of the camera's shots, and to the page by their path; ShotCamera.discard takes them off the phone. The Android
/// half is video/VideoEditPlugin.kt: same name, methods, shapes and codes.
@objc(VideoEditPlugin)
public class VideoEditPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VideoEditPlugin"
    public let jsName = "VideoEdit"
    public let pluginMethods: [CAPPluginMethod] = ["probe", "render", "copy", "cancel"]
        .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private struct Unreadable: Error {}
    private static let jpegQuality: CGFloat = 0.8

    @MainActor private var running: (render: VideoRender?, task: Task<Void, Never>)?
    private var observer: NSObjectProtocol?

    public override func load() {
        observer = NotificationCenter.default.addObserver(forName: .capacitorDecidePolicyForNavigationAction, object: nil, queue: .main) { [weak self] note in
            MainActor.assumeIsolated {
                // The page that waits for it is gone.
                if (note.object as? WKNavigationAction)?.targetFrame?.isMainFrame == true { self?.stop() }
            }
        }
    }

    deinit { observer.map(NotificationCenter.default.removeObserver) }

    /// { path, frames, frameEdge, posterEdge }: its facts, small frames from all over it, and a large first one.
    @objc func probe(_ call: CAPPluginCall) {
        guard let video = Self.file(call.getString("path")) else { return call.reject("path is required") }
        let count = call.getInt("frames") ?? 10, frameEdge = call.getDouble("frameEdge") ?? 160, posterEdge = call.getDouble("posterEdge") ?? 1280
        Task {
            do {
                let facts = try await VideoFacts.of(video)
                let frames = await VideoFacts.frames(of: video, count: count, edge: frameEdge, durationMs: facts.durationMs)
                let poster = await VideoFacts.frames(of: video, count: 1, edge: posterEdge, durationMs: facts.durationMs).first
                var answer: [String: Any] = ["width": facts.width, "height": facts.height, "durationMs": facts.durationMs, "hasSound": facts.hasSound,
                                             "isPlain": facts.isPlain, "frames": frames.compactMap(Self.packed)]
                if let poster = poster.flatMap(Self.packed) { answer["poster"] = poster }
                call.resolve(answer)
            } catch {
                call.reject("The video cannot be read: \(error.localizedDescription)", "failed")
            }
        }
    }

    /// The job as videoEdit.ts describes it. { path, size, mimeType }, or a rejection with cancelled, storage or failed.
    @objc func render(_ call: CAPPluginCall) {
        let file = Self.newFile()
        make(call, file) {
            let render = VideoRender(try Self.job(call, file))
            await MainActor.run { self.running?.render = render }
            try Task.checkCancellation()
            try await render.run { [weak self] part in self?.notifyListeners("videoProgress", data: ["part": part]) }
        }
    }

    /// { path }: the same video without what the camera wrote about the place.
    @objc func copy(_ call: CAPPluginCall) {
        guard let source = Self.file(call.getString("path")) else { return call.reject("path is required") }
        let file = Self.newFile()
        make(call, file) { try await VideoFacts.copyWithoutPlace(source, to: file) }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        Task { @MainActor in
            self.stop()
            call.resolve()
        }
    }

    @MainActor private func stop() {
        running?.task.cancel()
        running?.render?.cancel()
    }

    private func make(_ call: CAPPluginCall, _ file: URL, _ how: @escaping () async throws -> Void) {
        Task { @MainActor in
            let before = self.running
            self.stop()
            self.running = (nil, Task {
                // One at a time: a phone has few encoders.
                await before?.task.value
                do {
                    try Task.checkCancellation()
                    try FileManager.default.createDirectory(at: ShotCaptureDevice.folder, withIntermediateDirectories: true)
                    try await how()
                    try Task.checkCancellation()
                    let size = try FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int ?? 0
                    call.resolve(["path": file.path, "size": size, "mimeType": "video/mp4"])
                } catch {
                    try? FileManager.default.removeItem(at: file)
                    if error is CancellationError || Task.isCancelled { return call.reject("Stopped", "cancelled") }
                    CAPLog.print("[VideoEdit] a video could not be written:", error)
                    call.reject("The video cannot be written: \(error.localizedDescription)", Self.isFull ? "storage" : "failed")
                }
            })
        }
    }

    private static func job(_ call: CAPPluginCall, _ file: URL) throws -> VideoJob {
        guard let source = Self.file(call.getString("path")), let start = call.getInt("startMs"), let end = call.getInt("endMs"),
              let sound = call.getBool("sound"), let width = call.getDouble("sourceWidth"), let height = call.getDouble("sourceHeight"),
              let move = call.getArray("matrix") as? [NSNumber], move.count == 6,
              let outWidth = call.getInt("width"), let outHeight = call.getInt("height"),
              let videoBits = call.getInt("videoBits"), let audioBits = call.getInt("audioBits"),
              let layers = call.getArray("layers") as? [[String: Any]] else { throw Unreadable() }
        let at = move.map { CGFloat($0.doubleValue) }
        return VideoJob(source: source, file: file, startMs: start, endMs: end, sound: sound, size: CGSize(width: width, height: height),
                        matrix: CGAffineTransform(a: at[0], b: at[1], c: at[2], d: at[3], tx: at[4], ty: at[5]),
                        output: CGSize(width: outWidth, height: outHeight), videoBits: videoBits, audioBits: audioBits, layers: try layers.map(layer))
    }

    /// A moving one comes as the file it is: iOS reads it frame by frame.
    private static func layer(_ from: [String: Any]) throws -> VideoLayer {
        guard let data = (from["data"] as? String).flatMap({ Data(base64Encoded: $0) }) else { throw Unreadable() }
        func number(_ key: String) -> CGFloat? { (from[key] as? NSNumber).map { CGFloat($0.doubleValue) } }
        guard let x = number("x") else {
            guard let picture = CIImage(data: data) else { throw Unreadable() }
            return .still(picture)
        }
        guard let y = number("y"), let width = number("width"), let height = number("height"), let turn = number("turn"),
              let picture = MovingPicture(data: data) else { throw Unreadable() }
        return .moving(picture, middle: CGPoint(x: x, y: y), size: CGSize(width: width, height: height), turn: turn)
    }

    private static func newFile() -> URL { ShotCaptureDevice.folder.appendingPathComponent("\(UUID().uuidString).mp4") }

    private static var isFull: Bool {
        let values = try? FileManager.default.temporaryDirectory.resourceValues(forKeys: [.volumeAvailableCapacityKey])
        return (values?.volumeAvailableCapacity ?? .max) < 50_000_000
    }

    private static func packed(_ frame: CGImage) -> String? {
        UIImage(cgImage: frame).jpegData(compressionQuality: jpegQuality)?.base64EncodedString()
    }

    /// The phone's picker gives an address, everything of ours a plain path.
    private static func file(_ path: String?) -> URL? {
        guard let path, !path.isEmpty else { return nil }
        if let url = URL(string: path), url.scheme != nil { return url.isFileURL ? url : nil }
        return URL(fileURLWithPath: path)
    }
}
