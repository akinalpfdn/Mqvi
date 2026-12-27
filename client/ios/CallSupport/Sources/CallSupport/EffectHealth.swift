/// Watches one camera's effect: whether pictures still come out, and whether the device keeps up.
struct EffectHealth {
    enum Event: Equatable {
        /// No picture for a while. The camera must go off, viewers only see the last one.
        case failed
        /// Said once per camera, with the average time a picture takes.
        case slow(averageMs: Int)
    }

    static let failAfter = 3.0
    static let warmUp = 3.0
    static let window = 10.0
    /// Fewer than 20 pictures a second.
    static let slowMs = 50.0

    private var lastFrame: Double?
    private var failingSince: Double?
    private var windowStart: Double?
    private var total = 0.0
    private var count = 0.0
    private var saidSlow = false

    /// `now` in seconds. Pictures made in the background are slow by design and are not timed.
    mutating func frame(succeeded: Bool, tookMs: Double, now: Double, timed: Bool) -> Event? {
        // A paused camera starts over: the time it was away says nothing about the effect.
        if let lastFrame, now - lastFrame > 2 { restart() }
        lastFrame = now

        if succeeded {
            failingSince = nil
        } else {
            let since = failingSince ?? now
            failingSince = since
            guard now - since >= Self.failAfter else { return nil }
            restart()
            return .failed
        }

        guard timed, !saidSlow else {
            startOver()
            return nil
        }
        let start = windowStart ?? now + Self.warmUp
        windowStart = start
        guard now >= start else { return nil }
        total += tookMs
        count += 1
        guard now - start >= Self.window else { return nil }
        let average = total / count
        windowStart = now
        total = 0
        count = 0
        guard average >= Self.slowMs else { return nil }
        saidSlow = true
        return .slow(averageMs: Int(average.rounded()))
    }

    private mutating func restart() {
        failingSince = nil
        startOver()
    }

    private mutating func startOver() {
        windowStart = nil
        total = 0
        count = 0
    }
}
