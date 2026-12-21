import Foundation

/// A fresh local speaker event starts sampling. Never carry the last speaker
/// list across reconnects, or rely on receiving a matching stop event.
@MainActor
final class ChannelSpeech {
    enum Sample {
        case stopped, foreground, background

        init(connected: Bool, speaking: Bool, publishing: Bool, foreground: Bool) {
            guard connected, speaking, publishing else { self = .stopped; return }
            self = foreground ? .foreground : .background
        }
    }

    private var task: Task<Void, Never>?
    private var lastReport = -Double.infinity
    private let interval: TimeInterval

    init(interval: TimeInterval = 20) {
        self.interval = interval
    }

    func stop() {
        task?.cancel()
        task = nil
    }

    func start(sample: @escaping @MainActor () -> Sample, report: @escaping @MainActor () -> Void) {
        guard task == nil else { return }
        let interval = interval
        task = Task { @MainActor [weak self] in
            while !Task.isCancelled, let self {
                switch sample() {
                case .stopped:
                    self.stop()
                    return
                case .foreground:
                    break
                case .background:
                    let now = ProcessInfo.processInfo.systemUptime
                    if now - self.lastReport >= interval {
                        self.lastReport = now
                        report()
                    }
                }
                try? await Task.sleep(nanoseconds: UInt64(interval * 1_000_000_000))
            }
        }
    }
}
