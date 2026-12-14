import Capacitor
import UIKit
import WebKit

@objc(AttachmentSaverPlugin)
public class AttachmentSaverPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "AttachmentSaverPlugin"
    public let jsName = "AttachmentSaver"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "append", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discard", returnType: CAPPluginReturnPromise)
    ]

    private let io = DispatchQueue(label: "net.mqvi.attachment-export")
    private let root = FileManager.default.temporaryDirectory.appendingPathComponent("attachment-exports")
    private let limit = 100 * 1024 * 1024
    // Only the main queue presents the picker and owns its pending promise.
    private var pending: (picker: UIDocumentPickerViewController, call: CAPPluginCall, folder: URL)?

    public override func load() {
        io.async { [root] in try? FileManager.default.removeItem(at: root) }
    }

    private func transfer(_ call: CAPPluginCall) -> String? {
        guard let id = call.getString("id"), id.utf8.count == 32,
              id.allSatisfy({ $0.isHexDigit }) else {
            call.reject("Invalid download")
            return nil
        }
        return id
    }

    @objc func append(_ call: CAPPluginCall) {
        guard let id = transfer(call) else { return }
        guard let offset = call.getInt("offset"), (0..<limit).contains(offset) else {
            call.reject("Invalid offset")
            return
        }
        DispatchQueue.main.async {
            guard let webView = self.webView else { call.reject("Viewer closed"); return }
            webView.evaluateJavaScript("window.__mqviDownload_\(id)_\(offset)") { result, _ in
                self.io.async {
                    guard let text = result as? String, text.utf8.count <= 350000,
                          let data = Data(base64Encoded: text), (1...262144).contains(data.count),
                          offset + data.count <= self.limit else {
                        call.reject("Invalid attachment data")
                        return
                    }
                    do {
                        try FileManager.default.createDirectory(at: self.root, withIntermediateDirectories: true)
                        let file = self.root.appendingPathComponent(id)
                        if offset == 0 {
                            try data.write(to: file, options: .withoutOverwriting)
                        } else {
                            let output = try FileHandle(forWritingTo: file)
                            defer { try? output.close() }
                            guard try output.seekToEnd() == UInt64(offset) else {
                                call.reject("Incomplete attachment")
                                return
                            }
                            try output.write(contentsOf: data)
                        }
                        call.resolve()
                    } catch {
                        call.reject("Could not prepare attachment")
                    }
                }
            }
        }
    }

    @objc func discard(_ call: CAPPluginCall) {
        guard let id = transfer(call) else { return }
        io.async {
            try? FileManager.default.removeItem(at: self.root.appendingPathComponent(id))
            call.resolve()
        }
    }

    @objc func save(_ call: CAPPluginCall) {
        guard let id = transfer(call) else { return }
        guard let name = call.getString("name"), !name.isEmpty, !name.hasPrefix("."),
              !name.contains("/"), !name.contains("\\"), !name.contains(":"),
              name.rangeOfCharacter(from: .controlCharacters) == nil,
              let size = call.getInt("size"), (1...limit).contains(size) else {
            call.reject("Invalid attachment")
            return
        }
        io.async {
            let folder = self.root.appendingPathComponent(UUID().uuidString)
            let source = self.root.appendingPathComponent(id)
            let file = folder.appendingPathComponent(name)
            do {
                guard try source.resourceValues(forKeys: [.fileSizeKey]).fileSize == size else {
                    call.reject("Incomplete attachment")
                    return
                }
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
                try FileManager.default.moveItem(at: source, to: file)
            } catch {
                try? FileManager.default.removeItem(at: folder)
                call.reject("Could not prepare export")
                return
            }
            DispatchQueue.main.async {
                guard self.pending == nil, let host = self.bridge?.viewController,
                      host.viewIfLoaded?.window != nil, host.presentedViewController == nil else {
                    self.io.async { try? FileManager.default.removeItem(at: folder) }
                    call.reject("File picker unavailable")
                    return
                }
                let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
                picker.delegate = self
                self.pending = (picker, call, folder)
                host.present(picker, animated: true)
            }
        }
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finish(controller, saved: false)
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finish(controller, saved: !urls.isEmpty)
    }

    private func finish(_ controller: UIDocumentPickerViewController, saved: Bool) {
        guard let current = pending, current.picker === controller else { return }
        pending = nil
        io.async { try? FileManager.default.removeItem(at: current.folder) }
        current.call.resolve(["destination": saved ? "picked" : "cancelled"])
    }
}
