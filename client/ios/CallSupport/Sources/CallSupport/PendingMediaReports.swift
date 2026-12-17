import Foundation

/// A PushKit wake can end before Capacitor attaches. Only stable codes and times
/// are buffered. Logout or a different ring owner clears the entire buffer.
struct PendingMediaReports {
    private let defaults: UserDefaults
    private let key = "mqvi.call.reports"
    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    func clear() { defaults.removeObject(forKey: key) }

    func append(event: String, code: Int, now: Date = Date()) {
        var rows = valid(at: now)
        if let last = rows.last, last["event"] as? String == event, last["code"] as? Int == code,
           let time = last["occurred_at"] as? Int64, Int64(now.timeIntervalSince1970 * 1000) - time < 2000 { return }
        rows.append(["event": event, "code": code, "occurred_at": Int64(now.timeIntervalSince1970 * 1000)])
        defaults.set(Array(rows.suffix(8)), forKey: key)
    }

    func take(binding: RingBinding?, server: String, scope: String, now: Date = Date()) -> [[String: Any]] {
        guard let binding, binding.server == server, binding.accountScope == scope else { return [] }
        defer { clear() }
        return valid(at: now)
    }

    private func valid(at now: Date) -> [[String: Any]] {
        let rows = defaults.array(forKey: key) as? [[String: Any]] ?? []
        return rows.filter { row in
            guard let time = row["occurred_at"] as? Int64 else { return false }
            return (0...86400).contains(now.timeIntervalSince1970 - Double(time) / 1000)
        }
    }
}
