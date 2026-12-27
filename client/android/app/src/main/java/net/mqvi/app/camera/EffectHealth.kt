package net.mqvi.app.camera

/**
 * Watches one camera's effect: whether pictures still come out, and whether the device keeps up.
 * The same rules as iOS (CallSupport/EffectHealth.swift).
 */
internal class EffectHealth {
    sealed interface Event {
        /** No picture for a while. The camera must go off, viewers only see the last one. */
        data object Failed : Event

        /** Said once per camera, with the average time a picture takes. */
        data class Slow(val averageMs: Int) : Event
    }

    private var lastFrame: Double? = null
    private var failingSince: Double? = null
    private var windowStart: Double? = null
    private var total = 0.0
    private var count = 0
    private var saidSlow = false

    /** [now] in seconds. */
    fun frame(succeeded: Boolean, tookMs: Double, now: Double): Event? {
        // A paused camera starts over: the time it was away says nothing about the effect.
        lastFrame?.let { if (now - it > 2) restart() }
        lastFrame = now

        if (succeeded) {
            failingSince = null
        } else {
            val since = failingSince ?: now
            failingSince = since
            if (now - since < FAIL_AFTER) return null
            restart()
            return Event.Failed
        }

        if (saidSlow) return null
        val start = windowStart ?: (now + WARM_UP)
        windowStart = start
        if (now < start) return null
        total += tookMs
        count++
        if (now - start < WINDOW) return null
        val average = total / count
        windowStart = now
        total = 0.0
        count = 0
        if (average < SLOW_MS) return null
        saidSlow = true
        return Event.Slow(Math.round(average).toInt())
    }

    private fun restart() {
        failingSince = null
        windowStart = null
        total = 0.0
        count = 0
    }

    private companion object {
        const val FAIL_AFTER = 3.0
        const val WARM_UP = 3.0
        const val WINDOW = 10.0

        /** Fewer than 20 pictures a second. */
        const val SLOW_MS = 50.0
    }
}
