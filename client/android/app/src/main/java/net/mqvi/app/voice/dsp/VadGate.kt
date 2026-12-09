package net.mqvi.app.voice.dsp

import kotlin.math.exp
import kotlin.math.sqrt

/**
 * The mic sensitivity gate of the desktop app (client/src/audio/vadGateWorklet.js), on WebRTC's
 * 10 ms frames: RMS energy against the threshold, ~5 ms attack so first syllables pass, ~200 ms
 * release so word endings are not cut. The web runs 128-sample blocks (375 a second); the same time
 * constants at 100 frames a second give the same envelope, and the level ramps across each frame
 * instead of jumping, so a 10 ms step does not click.
 */
class VadGate {
    private var level = 0f

    /** [threshold] is RMS on the -1..1 scale (micSensitivity.ts); 0 or less lets everything through. */
    fun process(frame: FloatArray, count: Int, threshold: Float) {
        if (threshold <= 0f || count == 0) return
        var sumSq = 0.0
        for (i in 0 until count) {
            val s = frame[i] / FULL_SCALE
            sumSq += s * s
        }
        val rms = sqrt(sumSq / count).toFloat()
        val start = level
        level += if (rms >= threshold) ATTACK * (1f - level) else RELEASE * (0f - level)
        // Denormals: a closed gate is exactly closed.
        if (level < 0.001f) level = 0f
        val step = (level - start) / count
        for (i in 0 until count) frame[i] *= start + step * (i + 1)
    }

    fun reset() {
        level = 0f
    }

    companion object {
        /** 16-bit full scale: WebRTC's AudioBuffer holds samples in that range. */
        const val FULL_SCALE = 32768f
        private const val FRAMES_PER_SECOND = 100.0
        val ATTACK = (1.0 - exp(-1.0 / (0.005 * FRAMES_PER_SECOND))).toFloat()
        val RELEASE = (1.0 - exp(-1.0 / (0.200 * FRAMES_PER_SECOND))).toFloat()

        /** micSensitivity.ts sensitivityToThreshold: 100 → no gate, 0 → 0.04. */
        fun thresholdFor(sensitivity: Int): Float {
            val inverted = (100 - sensitivity.coerceIn(0, 100)) / 100f
            return 0.04f * inverted * inverted
        }
    }
}
