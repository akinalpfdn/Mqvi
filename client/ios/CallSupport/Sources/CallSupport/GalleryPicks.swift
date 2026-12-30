import Foundation

/// A marked photo or video, copied into a file of ours.
struct PickedFile: Equatable {
    var file: URL
    var name: String
    var mimeType: String
}

@MainActor
protocol GalleryPicksListener: AnyObject {
    func onPicking(_ id: String)
    func onPicked(_ id: String, _ file: PickedFile)
    func onFailed(_ id: String, _ error: Error)
    func onUnpicked(_ id: String)
}

/// What is marked in the phone's gallery panel, each brought into a file of ours. A mark that is taken away while its file is
/// on the way leaves no file and is not heard of again. The Android half is shot/GalleryPicks.kt.
@MainActor
final class GalleryPicks<Source> {
    /// Leaves nothing behind when it throws.
    private let read: @MainActor (Source) async throws -> PickedFile
    private let discard: @MainActor (PickedFile) -> Void
    private weak var listener: GalleryPicksListener?
    private var held = [String: (key: Int, task: Task<Void, Never>)]()
    private var lastKey = 0

    init(listener: GalleryPicksListener, read: @escaping @MainActor (Source) async throws -> PickedFile,
         discard: @escaping @MainActor (PickedFile) -> Void) {
        self.listener = listener
        self.read = read
        self.discard = discard
    }

    /// iOS tells everything that is marked each time. `source` is empty for what was marked before.
    func set(_ marked: [(id: String, source: Source)]) {
        let ids = Set(marked.map(\.id))
        for id in held.keys.filter({ !ids.contains($0) }).sorted() {
            drop(id)
            listener?.onUnpicked(id)
        }
        for (id, source) in marked where held[id] == nil { pick(id, source) }
    }

    private func pick(_ id: String, _ source: Source) {
        listener?.onPicking(id)
        lastKey += 1
        let key = lastKey
        let task = Task {
            do {
                let file = try await read(source)
                // The same picture can be marked again while the file of its first mark is still on the way.
                if held[id]?.key == key { listener?.onPicked(id, file) } else { discard(file) }
            } catch {
                guard held[id]?.key == key else { return }
                held[id] = nil
                listener?.onFailed(id, error)
            }
        }
        held[id] = (key, task)
    }

    /// The page does not want it any more.
    func drop(_ id: String) {
        held.removeValue(forKey: id)?.task.cancel()
    }

    func clear() {
        held.values.forEach { $0.task.cancel() }
        held = [:]
    }
}
