package net.mqvi.app.camera

import org.junit.Assert.assertEquals
import org.junit.Test

class EffectHealthTest {
    private val health = EffectHealth()

    /** Feeds frames at [fps] and returns what was reported. */
    private fun run(seconds: Double, from: Double = 0.0, fps: Int = 30, succeeded: Boolean = true, tookMs: Double = 10.0) =
        (0..(seconds * fps).toInt()).mapNotNull { health.frame(succeeded, tookMs, from + it.toDouble() / fps) }

    @Test
    fun `should stay quiet when pictures come out quickly`() = assertEquals(emptyList<Any>(), run(60.0))

    @Test
    fun `should forgive a short interruption`() {
        assertEquals(emptyList<Any>(), run(2.0, succeeded = false))
        assertEquals(emptyList<Any>(), run(1.0, from = 2.1))
        assertEquals(emptyList<Any>(), run(2.0, from = 3.2, succeeded = false))
    }

    @Test
    fun `should fail when no picture comes out for a while`() =
        assertEquals(listOf(EffectHealth.Event.Failed), run(3.1, succeeded = false))

    @Test
    fun `should not count the time a camera was paused`() {
        assertEquals(emptyList<Any>(), run(1.0, succeeded = false))
        assertEquals(emptyList<Any>(), run(2.0, from = 60.0, succeeded = false))
    }

    @Test
    fun `should say once that the phone is too slow`() =
        assertEquals(listOf(EffectHealth.Event.Slow(70)), run(60.0, fps = 14, tookMs = 70.0))
}
