import Foundation

/// Only app-issued handles can dial. Never use a display name or an old notification grant.
/// Keep the address book bounded and the OS intent itself in memory on the main queue.
final class CallRecents {
    @MainActor static let shared = CallRecents()

    private struct Entry: Codable {
        let handle: String
        let peer: String
        let server: String
        let scope: String
        let video: Bool
    }

    enum Result: Equatable {
        case unavailable
        case dial(peer: String, video: Bool)
    }

    private let defaults: UserDefaults
    private let key = "mqvi.callHistory.v1"
    private var entries: [Entry]
    private var pending: (handle: String, video: Bool?, time: TimeInterval)?
    private var last: (handle: String, time: TimeInterval)?

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        entries = defaults.data(forKey: key).flatMap { try? JSONDecoder().decode([Entry].self, from: $0) } ?? []
    }

    func clear() {
        pending = nil
        last = nil
        entries = []
        defaults.removeObject(forKey: key)
    }

    func handle(peer: String?, server: String, scope: String?, video: Bool) -> String {
        guard let peer, !peer.isEmpty, peer.utf8.count <= 128, let scope, !scope.isEmpty,
              RingBinding.validServer(server) else { return UUID().uuidString }
        let entry: Entry
        if let index = entries.firstIndex(where: {
            $0.peer == peer && $0.scope == scope && $0.server == server && $0.video == video
        }) {
            if index == 0 { return entries[0].handle }
            entry = entries.remove(at: index)
        } else {
            entry = Entry(handle: "mqvi-" + UUID().uuidString.lowercased(), peer: peer,
                          server: server, scope: scope, video: video)
        }
        entries.insert(entry, at: 0)
        if entries.count > 128 { entries.removeLast() }
        defaults.set(try? JSONEncoder().encode(entries), forKey: key)
        return entry.handle
    }

    // A suspended WebView can miss the wake-up event. Take only after a confirmed login
    // and a ready socket. Never replay the request on subsequent reconnects.
    func enqueue(handle: String, video: Bool?, now: TimeInterval) -> Bool {
        // CallKit can also return channel names and legacy display names.
        // Only a known DM may wake the page or replace a pending callback.
        guard entries.contains(where: { $0.handle == handle }) else { return false }
        if let pending, pending.handle == handle, now - pending.time <= 30 { return false }
        if let last, last.handle == handle && now - last.time < 2 { return false }
        pending = (handle, video, now)
        return true
    }

    func take(server: String, scope: String, now: TimeInterval) -> Result? {
        guard let request = pending else { return nil }
        pending = nil
        last = (request.handle, now)
        guard (0...30).contains(now - request.time),
              let entry = entries.first(where: { $0.handle == request.handle }),
              entry.scope == scope, entry.server == server else { return .unavailable }
        return .dial(peer: entry.peer, video: request.video ?? entry.video)
    }
}
