import Foundation

/// What the file picker plugin copies into the app's cache for the page, each in a folder with a UUID for a name. It never
/// takes them away.
struct PickedCopies {
    let caches: URL

    /// Takes a copy away once the page has read it. False when the path is none of the picker's, which stays.
    func discard(_ path: String) -> Bool {
        guard let file = path.hasPrefix("file:") ? URL(string: path) : URL(fileURLWithPath: path) else { return false }
        let folder = file.standardizedFileURL.deletingLastPathComponent()
        guard UUID(uuidString: folder.lastPathComponent) != nil,
              folder.deletingLastPathComponent().path == caches.standardizedFileURL.path else { return false }
        try? FileManager.default.removeItem(at: folder)
        return true
    }

    /// Those left by an app that was killed, or by one from before they were taken away. Only what is there now: the work may
    /// take a while, and the user may pick something meanwhile.
    @discardableResult
    func sweep() -> Task<Void, Never> {
        let left = ((try? FileManager.default.contentsOfDirectory(at: caches, includingPropertiesForKeys: [.isDirectoryKey])) ?? [])
            .filter { UUID(uuidString: $0.lastPathComponent) != nil && (try? $0.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true }
        return Task.detached(priority: .utility) {
            for folder in left { try? FileManager.default.removeItem(at: folder) }
        }
    }
}
