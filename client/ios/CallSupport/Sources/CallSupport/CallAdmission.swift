import Foundation

/// A VoIP push can name a registration, never the host to which a key is sent.
struct RingBinding: Codable, Equatable {
    let server: String
    let registration: String
    let accountScope: String?

    // APNs registration IDs can be reused across accounts. Token rotation by itself
    // should not end an ongoing call for this account.
    func replaces(_ previous: RingBinding?) -> Bool {
        guard let previous else { return false }
        return previous.server != server || previous.accountScope != accountScope
    }

    init?(server: String, registration: String, accountScope: String? = nil) {
        guard !registration.isEmpty, Self.validServer(server) else { return nil }
        self.server = server
        self.registration = registration
        self.accountScope = accountScope
    }

    static func validServer(_ server: String) -> Bool {
        guard let parts = URLComponents(string: server), parts.scheme?.lowercased() == "https",
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil, parts.url != nil else { return false }
        return true
    }
}

struct RingAction {
    let callId: String
    let notificationId: String
    let groupId: String?
    let groupPeer: String?
    let key: String
    let binding: RingBinding
    let video: Bool

    init?(payload: [AnyHashable: Any], binding: RingBinding?) {
        guard let binding, payload["registration_id"] as? String == binding.registration,
              let id = payload["call_id"] as? String, UUID(uuidString: id)?.uuidString.lowercased() == id,
              let key = payload["ring_key"] as? String, key.utf8.count == 64,
              key.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
        else { return nil }
        if payload["type"] as? String == "group_call" {
            guard let ring = payload["ring_id"] as? String, UUID(uuidString: ring)?.uuidString.lowercased() == ring,
                  let group = payload["group_id"] as? String, !group.isEmpty,
                  let member = payload["membership_id"] as? String, !member.isEmpty else { return nil }
            notificationId = ring
            groupId = group
            groupPeer = "group:\(group):\(member)"
        } else {
            notificationId = id
            groupId = nil
            groupPeer = nil
        }
        self.binding = binding
        callId = id
        self.key = key
        video = payload["call_type"] as? String == "video"
    }
}

/// Only a matching page may take over a native call. No bridge response carries the end key.
struct DirectOwner {
    let id: String
    let server: String
    let caller: Bool
    let endKey: String?
    let interval: Int?
    let groupId: String?
    let rejoinKey: String?
    private(set) var instance: String
    private(set) var awaitingPage: Bool

    init?(id: String, server: String, instance: String, caller: Bool, endKey: String?,
          interval: Int?, awaitingPage: Bool = false, groupId: String? = nil, rejoinKey: String? = nil) {
        guard UUID(uuidString: id)?.uuidString.lowercased() == id, !instance.isEmpty,
              RingBinding.validServer(server) else { return nil }
        self.id = id
        self.server = server
        self.instance = instance
        self.caller = caller
        self.endKey = endKey
        self.interval = interval
        self.groupId = groupId
        self.rejoinKey = rejoinKey
        self.awaitingPage = awaitingPage
    }

    mutating func adopt(id: String, server: String, from: String, instance: String) -> Bool {
        guard self.id == id, self.server == server, self.instance == from, !instance.isEmpty else { return false }
        self.instance = instance
        awaitingPage = false
        return true
    }
}

/// What becomes of a DM or group call whose room is gone. Mirrors Android's CallDrop.kt.
enum CallDrop {
    /// Ask the server for a new token: it knows whether the call is still here.
    case rejoin
    /// Another device of the user has the call.
    case moved
    case end
    /// The page is awake and rejoins by itself.
    case page

    static func of(pushedOut: Bool, owner: DirectOwner, foreground: Bool) -> CallDrop {
        if owner.groupId != nil && owner.rejoinKey != nil { return .rejoin }
        if foreground && !owner.awaitingPage { return .page }
        guard pushedOut else { return .end }
        // Pushed out by the same user. Only a call that was moved here has a key to come back with:
        // the device it left may have returned with its old token.
        return owner.rejoinKey != nil ? .rejoin : .moved
    }
}

/// Device-level settings must be available to PushKit before a WebView exists.
struct CallAudioPreferences: Equatable {
    private static let key = "mqvi.call.switches"
    let muted: Bool
    let deafened: Bool

    init(muted: Bool, deafened: Bool) {
        self.muted = muted || deafened
        self.deafened = deafened
    }

    init(defaults: UserDefaults = .standard) {
        let saved = defaults.dictionary(forKey: Self.key)
        self.init(muted: saved?["muted"] as? Bool ?? false, deafened: saved?["deafened"] as? Bool ?? false)
    }

    func save(in defaults: UserDefaults = .standard) {
        defaults.set(["muted": muted, "deafened": deafened], forKey: Self.key)
    }

    func applying(systemMute: Bool?) -> Self {
        guard let systemMute else { return self }
        return Self(muted: systemMute, deafened: systemMute && deafened)
    }
}

/// Watches belong to a single room. Gains are user choices, independent of a
/// temporary local or server deafen. All mutations are owned by the plugin's main actor.
struct RoomPlayback {
    private(set) var watched: Set<String> = []
    var microphone: [String: Double] = [:]
    var screenShare: [String: Double] = [:]
    var fallback: Double = 1

    mutating func leaveRoom() {
        watched.removeAll()
    }

    mutating func watch(_ users: [String], callID: String?, ownerID: String?) -> Bool {
        guard callID == ownerID else { return false }
        watched = Set(users)
        return true
    }

    func gain(for user: String, share: Bool, deafened: Bool) -> Double {
        if deafened { return 0 }
        return (share ? screenShare : microphone)[user] ?? fallback
    }
}

/// A system End may precede a successful HTTP response. Only the live attempt may take media.
@MainActor
final class DirectCallCoordinator {
    private(set) var generation = 0
    private var heartbeat: Task<Void, Never>?
    private var recovery: Task<Void, Never>?

    /// A system answer may only start camera adoption in the foreground. A live SDK
    /// reconnect still owns its room and can be adopted without another connect.
    func adoptable(live: Bool, foreground: Bool) -> DirectOwner? {
        guard let owner, live, recovery == nil, foreground || !owner.awaitingPage else { return nil }
        return owner
    }

    /// After a terminal disconnect the page gets its 90 s rejoin window plus
    /// one outstanding 10 s token request and bridge scheduling time.
    func awaitRejoin(timeout: UInt64 = 105_000_000_000, expire: @escaping @MainActor (String) async -> Void) {
        guard let owner, !owner.awaitingPage, recovery == nil else { return }
        let attempt = generation
        recovery = Task { @MainActor [weak self] in
            do { try await Task.sleep(nanoseconds: timeout) } catch { return }
            guard let self, self.generation == attempt, self.recovery != nil else { return }
            await expire(owner.id)
        }
    }

    func orphanedDrop(server: String, instance: String) -> String? {
        guard recovery != nil, let owner, owner.server == server, !instance.isEmpty,
              instance != owner.instance else { return nil }
        return owner.id
    }

    private func cancelRecovery() {
        recovery?.cancel()
        recovery = nil
    }

    private(set) var pendingVideo = false
    var callID: String? { owner?.id ?? pending }

    func startHeartbeat(video: Bool, pulse: @escaping (DirectOwner) async -> Void) {
        guard let owner else { return }
        pendingVideo = owner.awaitingPage && video
        heartbeat?.cancel()
        heartbeat = Task { await pulse(owner) }
    }

    private func stopWaitingForPage() {
        heartbeat?.cancel()
        heartbeat = nil
        pendingVideo = false
    }

    private(set) var pending: String?
    private(set) var owner: DirectOwner?
    var occupied: Bool { pending != nil || owner != nil }

    func begin(_ id: String) -> Bool {
        guard !occupied else { return false }
        generation += 1
        pending = id
        return true
    }

    func claim(_ next: DirectOwner) -> Bool {
        if next.awaitingPage {
            guard pending == next.id, owner == nil else { return false }
        } else {
            guard pending == nil else { return false }
            if let owner {
                guard owner.id == next.id, owner.server == next.server,
                      owner.instance == next.instance, !owner.awaitingPage else { return false }
            }
        }
        cancelRecovery()
        generation += 1
        pending = nil
        owner = next
        return true
    }

    func adopt(id: String, server: String, from: String, instance: String) -> Bool {
        guard recovery == nil, owner?.adopt(id: id, server: server, from: from, instance: instance) == true else { return false }
        // The heartbeat goes on: with the page asleep, only its refusal says that the call moved.
        pendingVideo = false
        return true
    }

    func end(_ id: String) -> DirectOwner? {
        guard callID == id else { return nil }
        generation += 1
        cancelRecovery()
        stopWaitingForPage()
        if pending == id { pending = nil }
        guard owner?.id == id else { return nil }
        defer { owner = nil }
        return owner
    }
}
