package net.mqvi.app.voice.dsp

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VadGateTest {
    private fun tone(amplitude: Float, count: Int = 480) = FloatArray(count) { i -> if (i % 2 == 0) amplitude else -amplitude }

    @Test
    fun `should let everything through when the sensitivity is 100`() {
        val frame = tone(10f)

        VadGate().process(frame, frame.size, VadGate.thresholdFor(100))

        assertEquals(10f, frame[0], 0f)
    }

    @Test
    fun `should map sensitivity to the desktop app's thresholds`() {
        assertEquals(0f, VadGate.thresholdFor(100), 0f)
        assertEquals(0.01f, VadGate.thresholdFor(50), 1e-6f)
        assertEquals(0.04f, VadGate.thresholdFor(0), 1e-6f)
    }

    @Test
    fun `should open within about 5 ms of speech, without a jump inside the frame`() {
        val gate = VadGate()
        val speech = tone(0.1f * VadGate.FULL_SCALE)

        gate.process(speech, speech.size, VadGate.thresholdFor(50))

        // One 10 ms frame of attack: the level ends near 1 - e^-2 and rises sample by sample.
        assertEquals(0.1f * VadGate.FULL_SCALE * VadGate.ATTACK, speech.last() * (if (speech.size % 2 == 0) -1 else 1), 1f)
        assertTrue(kotlin.math.abs(speech[1]) < kotlin.math.abs(speech[479]))
    }

    @Test
    fun `should silence noise below the threshold once closed`() {
        val gate = VadGate()
        val noise = tone(0.001f * VadGate.FULL_SCALE)

        gate.process(noise, noise.size, VadGate.thresholdFor(50))

        assertEquals(0f, noise.last(), 0f)
    }

    @Test
    fun `should keep word endings for about 200 ms after speech stops`() {
        val gate = VadGate()
        val threshold = VadGate.thresholdFor(50)
        repeat(10) { gate.process(tone(0.1f * VadGate.FULL_SCALE), 480, threshold) }

        val pause = tone(0.001f * VadGate.FULL_SCALE)
        repeat(5) { gate.process(pause.copyOf(), 480, threshold) }
        val after50ms = tone(1000f)
        gate.process(after50ms, 480, threshold)

        assertTrue("gate still mostly open 60 ms into a pause", kotlin.math.abs(after50ms.last()) > 500f)
    }
}
