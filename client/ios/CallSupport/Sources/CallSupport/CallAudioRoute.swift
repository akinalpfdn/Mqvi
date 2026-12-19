import Foundation

/// The input UID stays native. Only the short-lived ids in State are shared with the page.
struct CallDevice: Hashable {
    enum Kind: String { case automatic, bluetooth, wired, earpiece, speaker, other }
    let kind: Kind
    let uid: String

    init(_ kind: Kind, uid: String = "") {
        self.kind = kind
        self.uid = uid
    }

    static let automatic = CallDevice(.automatic)
    static let speaker = CallDevice(.speaker)
    static let earpiece = CallDevice(.earpiece)
    static let other = CallDevice(.other)

    private static let key = "mqvi.call.route.v1"

    static func load(_ defaults: UserDefaults) -> Self {
        guard let saved = defaults.dictionary(forKey: key) as? [String: String],
              let kind = Kind(rawValue: saved["kind"] ?? "") else { return .automatic }
        switch kind {
        case .bluetooth, .wired:
            guard let uid = saved["uid"], !uid.isEmpty else { return .automatic }
            return Self(kind, uid: uid)
        case .speaker: return .speaker
        case .earpiece: return .earpiece
        default: return .automatic
        }
    }

    func save(_ defaults: UserDefaults) {
        if self == .automatic { defaults.removeObject(forKey: Self.key) }
        else { defaults.set(["kind": kind.rawValue, "uid": uid], forKey: Self.key) }
    }
}

struct CallRouteReading {
    struct Port {
        let device: CallDevice
        var name: String?
    }
    var ports: [Port] = []
    var current: CallDevice?
    var available: Set<CallDevice> { Set(ports.map(\.device)) }
}

@MainActor
protocol CallRouteSession: AnyObject {
    func read() -> CallRouteReading
    func apply(_ device: CallDevice) throws
    func observe(_ change: @escaping @MainActor (CallAudioRoute.Event) -> Void)
    func monitorProximity(_ enabled: Bool)
    func stop()
}

/// One per native engine, including calls answered before the page loads. Only CallKit or
/// the existing SDK fallback can open the gate. A route notification cannot activate audio.
@MainActor
final class CallAudioRoute {
    enum Event {
        case refresh, hardware, sessionChanged, interrupted, resumed
        case possibleSelection(previous: CallDevice?)
    }

    struct State: Equatable {
        struct Option: Equatable {
            let id: String
            let kind: String
            let name: String?
        }
        var generation = 0
        var revision = 0
        var status = "idle"
        var devices: [Option] = []
        var currentId: String?
        var preferredKind = "automatic"
        var preferredId: String?
        var pendingId: String?
    }

    private struct Request {
        let target: CallDevice
        let complete: (String?) -> Void
    }

    private let session: CallRouteSession
    private let defaults: UserDefaults
    private let changed: (State) -> Void
    private let timeoutNS: UInt64
    private let uptime: () -> TimeInterval
    // A category change, preferred input and output override can each produce a delayed
    // notification. Only infer a system menu choice once our own writes have settled.
    private var settlingUntil: TimeInterval = 0
    // A foreground read can see a change before its queued notification. Only
    // the matching notification on unchanged hardware can establish intent.
    private var observed: (from: CallDevice, to: CallDevice, expires: TimeInterval)?
    private var abandoned: (target: CallDevice, expires: TimeInterval)?
    private var saved: CallDevice
    private var ids: [CallDevice: String] = [:]
    private var nextId = 0
    private var active = false
    private var interrupted = false
    private var last = CallRouteReading()
    private var request: Request?
    private var timeout: Task<Void, Never>?
    private(set) var state = State()
    var ownsSession: Bool { state.status != "idle" }

    init(session: CallRouteSession, defaults: UserDefaults = .standard,
         timeoutNS: UInt64 = 4_000_000_000,
         uptime: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
         changed: @escaping (State) -> Void) {
        self.session = session
        self.defaults = defaults
        self.changed = changed
        self.timeoutNS = timeoutNS
        self.uptime = uptime
        saved = .load(defaults)
        state.preferredKind = saved.kind.rawValue
    }

    func attach(active: Bool) {
        detach()
        state.generation += 1
        let generation = state.generation
        session.observe { [weak self] event in
            guard let self, self.state.generation == generation else { return }
            self.refresh(event)
        }
        publish("waiting")
        setActive(active)
    }

    func detach() {
        guard state.status != "idle" else { return }
        state.generation += 1
        session.stop()
        active = false
        interrupted = false
        finish("superseded", status: "idle")
        abandoned = nil
    }

    func setActive(_ enabled: Bool) {
        guard state.status != "idle", enabled != active else { return }
        active = enabled
        if enabled {
            interrupted = false
            restore()
        } else {
            finish("superseded", status: "waiting")
        }
    }

    private func publish(_ status: String) {
        if status != "active" {
            last = CallRouteReading()
            observed = nil
            abandoned = nil
        }
        var options = last.ports
        if status == "active" {
            options.insert(.init(device: .automatic), at: 0)
            if last.current == .other { options.append(.init(device: .other)) }
        }
        let old = ids
        ids = [:]
        var next = State(generation: state.generation, revision: state.revision, status: status)
        for port in options where ids[port.device] == nil {
            let id: String
            if port.device == .automatic { id = "automatic" }
            else if let previous = old[port.device] { id = previous }
            else { nextId += 1; id = "d\(nextId)" }
            ids[port.device] = id
            next.devices.append(.init(id: id, kind: port.device.kind.rawValue, name: port.name))
        }
        next.currentId = last.current.flatMap { ids[$0] }
        next.preferredKind = saved.kind.rawValue
        next.preferredId = ids[saved]
        next.pendingId = request.flatMap { ids[$0.target] }
        guard next != state else { return }
        next.revision += 1
        state = next
        // Only the actual output counts. Waiting, interrupted and detached sessions clear last.
        session.monitorProximity(last.current == .earpiece && next.currentId != nil)
        changed(next)
    }

    /// Keep the preference through a missing headset. A failed restore must never end the call.
    private func restore() {
        observed = nil
        let reading = session.read()
        let target: CallDevice = reading.available.contains(saved) ? saved : .automatic
        settlingUntil = uptime() + 0.75
        do {
            try session.apply(target)
        } catch {
            if target != .automatic { try? session.apply(.automatic) }
        }
        last = session.read()
        publish("active")
    }

    private func selection(_ event: Event, before: CallRouteReading, now: TimeInterval)
        -> (from: CallDevice, to: CallDevice)? {
        if before.available != last.available {
            observed = nil
            abandoned = nil
            return nil
        }
        if case .refresh = event {
            guard before.current != last.current else { return nil }
            observed = nil
            if let from = before.current, let to = last.current, now >= settlingUntil {
                observed = (from, to, now + 0.75)
            }
            return nil
        }
        if case .hardware = event { abandoned = nil }
        defer { observed = nil }
        guard case .possibleSelection(let previous) = event,
              let previous, let current = last.current, previous != current,
              last.available.contains(current), current != request?.target else { return nil }
        if previous == before.current { return (previous, current) }
        guard let observed, observed.from == previous, observed.to == current,
              now < observed.expires else { return nil }
        return (previous, current)
    }

    func refresh(_ event: Event = .refresh) {
        guard active else { return }
        switch event {
        case .interrupted:
            interrupted = true
            return finish("unavailable", status: "waiting")
        case .resumed:
            guard interrupted else { return }
            interrupted = false
            return restore()
        default: break
        }
        guard !interrupted else { return }
        let before = last
        last = session.read()
        let topologyChanged = before.available != last.available
        let now = uptime()
        if let change = selection(event, before: before, now: now) {
            if let abandoned, change.to == abandoned.target, now < abandoned.expires {
                // Correct a late switch only if it displaced the confirmed choice.
                self.abandoned = nil
                if request == nil, change.from == saved { return restore() }
            } else if now >= settlingUntil {
                abandoned = nil
                remember(change.to)
                return finish("superseded")
            }
        }
        if let request {
            if request.target != .automatic && !last.available.contains(request.target) {
                return finish("unavailable", rollback: true)
            }
            if request.target == last.current || (request.target == .automatic && last.current != nil) {
                remember(request.target)
                return finish(nil)
            }
        } else if saved != .automatic {
            let wasPresent = before.available.contains(saved)
            let present = last.available.contains(saved)
            if wasPresent != present { return restore() }
            if case .hardware = event, topologyChanged, present, last.current != saved { return restore() }
        }
        publish("active")
    }

    func select(id: String, generation: Int, revision: Int, complete: @escaping (String?) -> Void) {
        refresh()
        guard state.generation == generation, state.revision == revision else { return complete("stale") }
        guard state.status == "active", let device = ids.first(where: { $0.value == id })?.key,
              device != .other else { return complete("unavailable") }
        timeout?.cancel()
        abandoned = request.map { ($0.target, uptime() + 4) }
        request?.complete("superseded")
        request = Request(target: device, complete: complete)
        observed = nil
        publish("active")
        settlingUntil = uptime() + 0.75
        do {
            try session.apply(device)
        } catch {
            return finish("failed", rollback: true)
        }
        let wait = timeoutNS
        timeout = Task { @MainActor [weak self] in
            do { try await Task.sleep(nanoseconds: wait) } catch { return }
            guard let self, self.state.generation == generation else { return }
            self.refresh()
            if self.request != nil { self.finish("failed", rollback: true) }
        }
        refresh()
    }

    private func remember(_ device: CallDevice) {
        guard saved != device else { return }
        saved = device
        saved.save(defaults)
    }

    private func finish(_ error: String?, status: String = "active", rollback: Bool = false) {
        timeout?.cancel()
        timeout = nil
        let previous = request
        observed = nil
        if error != nil, let previous { abandoned = (previous.target, uptime() + 4) }
        request = nil
        if rollback { restore() } else { publish(status) }
        previous?.complete(error)
    }
}
