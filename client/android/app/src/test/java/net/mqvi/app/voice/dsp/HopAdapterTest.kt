package net.mqvi.app.voice.dsp

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class HopAdapterTest {
    /** An engine that returns its input: the adapter alone shapes what comes out. */
    private fun passThrough(hop: Int, hops: MutableList<FloatArray> = mutableListOf()) =
        HopAdapter(hop) { input, output -> hops += input.copyOf(); input.copyInto(output) }

    @Test
    fun `should give every frame a full frame back, one hop late`() {
        val adapter = passThrough(768)
        val stream = FloatArray(480 * 20) { (it + 1).toFloat() }
        val out = FloatArray(stream.size)

        for (f in 0 until 20) {
            val frame = stream.copyOfRange(f * 480, (f + 1) * 480)
            adapter.process(frame, 480)
            frame.copyInto(out, f * 480)
        }

        // The first hop's worth is the silence it was primed with; then the stream, delayed by 768.
        assertEquals(0f, out[767], 0f)
        assertArrayEquals(stream.copyOfRange(0, out.size - 768), out.copyOfRange(768, out.size), 0f)
    }

    @Test
    fun `should hand the engine whole hops in order`() {
        val hops = mutableListOf<FloatArray>()
        val adapter = passThrough(768, hops)
        for (f in 0 until 8) adapter.process(FloatArray(480) { (f * 480 + it).toFloat() }, 480)

        assertEquals(5, hops.size)
        assertEquals(768f, hops[1][0], 0f)
        assertEquals(768f * 5 - 1, hops[4][767], 0f)
    }
}
