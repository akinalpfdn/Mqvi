package net.mqvi.app.voice

import kotlin.math.max
import kotlin.math.min

/** What a screen share captures: the screen's own shape, scaled down to a smaller side of at most [shortSide]. */
internal data class ShareSize(val long: Int, val short: Int) {
    companion object {
        fun of(screenWidth: Int, screenHeight: Int, shortSide: Int): ShareSize {
            val long = max(screenWidth, screenHeight)
            val short = min(screenWidth, screenHeight)
            if (short <= shortSide) return ShareSize(even(long), even(short))
            return ShareSize(even((long.toLong() * shortSide / short).toInt()), even(shortSide))
        }

        /** Video encoders take even sizes only. */
        private fun even(value: Int) = value and 1.inv()
    }
}
