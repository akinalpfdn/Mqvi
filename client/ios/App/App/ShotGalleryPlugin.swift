import Capacitor
import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// The page's side of the gallery in the photo screen (client/src/native/shotGallery.ts): the system's own row of the newest
/// photos in a box of ours. It draws and is touched outside of this app, which only gets what the user marks: so it needs no
/// permission. What is marked is copied into the folder of the camera's shots; ShotCamera.discard takes it off the phone.
/// The Android half is shot/ShotGalleryPlugin.kt: same name, methods, shapes and events.
@objc(ShotGalleryPlugin)
public class ShotGalleryPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ShotGalleryPlugin"
    public let jsName = "ShotGallery"
    public let pluginMethods: [CAPPluginMethod] = ["open", "place", "show", "drop", "close"]
        .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private struct TooLarge: Error {}
    private struct Unreadable: Error {}

    @MainActor private var picker: PHPickerViewController?
    @MainActor private var maxBytes = 0
    @MainActor private lazy var picks = GalleryPicks<NSItemProvider>(listener: self, read: { [weak self] source in
        guard let self else { throw Unreadable() }
        return try await Self.read(source, maxBytes: self.maxBytes)
    }, discard: { try? FileManager.default.removeItem(at: $0.file) })
    private var observer: NSObjectProtocol?

    public override func load() {
        observer = NotificationCenter.default.addObserver(forName: .capacitorDecidePolicyForNavigationAction, object: nil, queue: .main) { [weak self] note in
            MainActor.assumeIsolated {
                // The page that asked for it is gone.
                if (note.object as? WKNavigationAction)?.targetFrame?.isMainFrame == true { self?.hide() }
            }
        }
    }

    deinit { observer.map(NotificationCenter.default.removeObserver) }

    /// { box, maxFiles, maxBytes, photosOnly }. { shown: false } on a phone that has no such panel.
    @objc func open(_ call: CAPPluginCall) {
        guard let box = CGRect(box: call), let maxFiles = call.getInt("maxFiles"), let maxBytes = call.getDouble("maxBytes") else {
            return call.reject("box, maxFiles and maxBytes are required")
        }
        let photosOnly = call.getBool("photosOnly") ?? false
        Task { @MainActor in
            self.hide()
            guard #available(iOS 17, *), let parent = self.bridge?.viewController, let page = self.bridge?.webView,
                  page.isDescendant(of: parent.view) else { return call.resolve(["shown": false]) }
            self.maxBytes = Int(maxBytes)
            // With the library named, marks have names too, and can be taken away. It asks for nothing.
            var look = PHPickerConfiguration(photoLibrary: .shared())
            look.mode = .compact
            look.selection = .continuous
            look.selectionLimit = maxFiles
            if photosOnly { look.filter = .images }
            look.disabledCapabilities = [.search, .stagingArea, .collectionNavigation, .selectionActions]
            look.edgesWithoutContentMargins = .all
            // As it is: the editor makes what everyone can show, and iOS would first write a long video anew.
            look.preferredAssetRepresentationMode = .current
            let picker = PHPickerViewController(configuration: look)
            picker.delegate = self
            picker.overrideUserInterfaceStyle = .dark
            parent.addChild(picker)
            // Inside the page's view, which is all that its controller has: iOS ends the app for a picker anywhere else.
            page.addSubview(picker.view)
            picker.didMove(toParent: parent)
            self.picker = picker
            self.place(box)
            call.resolve(["shown": true, "canGrow": false])
        }
    }

    @objc func place(_ call: CAPPluginCall) {
        guard let box = CGRect(box: call) else { return call.reject("box is required") }
        Task { @MainActor in
            self.place(box)
            call.resolve()
        }
    }

    /// { shown }. It lies over the page, so it goes for whatever the page has to show there.
    @objc func show(_ call: CAPPluginCall) {
        guard let shown = call.getBool("shown") else { return call.reject("shown is required") }
        Task { @MainActor in
            self.picker?.view.isHidden = !shown
            call.resolve()
        }
    }

    /// { id }. The page does not want it: the mark goes too.
    @objc func drop(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { return call.reject("id is required") }
        Task { @MainActor in
            self.picks.drop(id)
            if #available(iOS 16, *) { self.picker?.deselectAssets(withIdentifiers: [id]) }
            call.resolve()
        }
    }

    @objc func close(_ call: CAPPluginCall) {
        Task { @MainActor in
            self.hide()
            call.resolve()
        }
    }

    @MainActor private func place(_ box: CGRect) {
        picker?.view.frame = box
    }

    @MainActor private func hide() {
        picks.clear()
        guard let picker else { return }
        picker.willMove(toParent: nil)
        picker.view.removeFromSuperview()
        picker.removeFromParent()
        self.picker = nil
    }

    private static func read(_ source: NSItemProvider, maxBytes: Int) async throws -> PickedFile {
        let type = source.hasItemConformingToTypeIdentifier(UTType.movie.identifier) ? UTType.movie : UTType.image
        return try await withCheckedThrowingContinuation { done in
            source.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
                done.resume(with: Result {
                    guard let url else { throw error ?? Unreadable() }
                    let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                    // The editor makes a video fit.
                    guard type == .movie || size <= maxBytes else { throw TooLarge() }
                    try FileManager.default.createDirectory(at: ShotCaptureDevice.folder, withIntermediateDirectories: true)
                    let file = ShotCaptureDevice.folder.appendingPathComponent(UUID().uuidString).appendingPathExtension(url.pathExtension)
                    // The system takes its own away as soon as this returns.
                    do { try FileManager.default.copyItem(at: url, to: file) } catch {
                        try? FileManager.default.removeItem(at: file)
                        throw error
                    }
                    let kind = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                    return PickedFile(file: file, name: url.lastPathComponent, mimeType: kind)
                })
            }
        }
    }
}

extension ShotGalleryPlugin: PHPickerViewControllerDelegate {
    public func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        guard picker === self.picker else { return }
        picks.set(results.compactMap { result in result.assetIdentifier.map { ($0, result.itemProvider) } })
    }
}

extension ShotGalleryPlugin: GalleryPicksListener {
    func onPicking(_ id: String) { notifyListeners("galleryPicking", data: ["id": id]) }

    func onPicked(_ id: String, _ file: PickedFile) {
        let size = (try? FileManager.default.attributesOfItem(atPath: file.file.path)[.size] as? Int) ?? 0
        notifyListeners("galleryPicked", data: ["id": id, "path": file.file.path, "size": size, "name": file.name, "mimeType": file.mimeType])
    }

    func onFailed(_ id: String, _ error: Error) {
        CAPLog.print("[ShotGallery] a marked file could not be read:", error)
        notifyListeners("galleryFailed", data: ["id": id, "reason": error is TooLarge ? "size" : "unreadable"])
    }

    func onUnpicked(_ id: String) { notifyListeners("galleryUnpicked", data: ["id": id]) }
}

extension CGRect {
    /// { box: { x, y, width, height } } in the page's CSS px. Nil when there is no such place.
    init?(box call: CAPPluginCall) {
        guard let box = call.getObject("box"), let width = box["width"] as? Double, let height = box["height"] as? Double,
              width >= 1, height >= 1 else { return nil }
        self.init(x: box["x"] as? Double ?? 0, y: box["y"] as? Double ?? 0, width: width, height: height)
    }
}
