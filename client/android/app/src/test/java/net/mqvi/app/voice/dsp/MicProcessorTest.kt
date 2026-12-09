package net.mqvi.app.voice.dsp

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertFalse
import java.nio.ByteOrder

class MicProcessorTest {
    /** As webrtc-sdk hands it: a direct buffer of little-endian floats in 16-bit range. */
    private fun buffer(samples: FloatArray): ByteBuffer {
        val buf = ByteBuffer.allocateDirect(samples.size * 4).order(ByteOrder.LITTLE_ENDIAN)
        buf.asFloatBuffer().put(samples)
        // JNI's direct buffers start big-endian; the processor must not depend on the order it is given.
        return buf.order(ByteOrder.BIG_ENDIAN)
    }

    private fun read(buf: ByteBuffer): FloatArray {
        val floats = buf.duplicate().order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
        return FloatArray(floats.remaining()).also { floats.get(it) }
    }

    private class FakeDenoiser(val tag: NoiseReduction) : Denoiser {
        var frames = 0
        var closed = false
        override val frameSize = 480
        override fun process(frame: FloatArray) {
            frames++
            for (i in 0 until frameSize) frame[i] *= 0.5f
        }
        override fun close() {
            closed = true
        }
    }

    @Test
    fun `should scale the mic by the input volume before anything else, in the buffer WebRTC sends`() {
        val processor = MicProcessor { null }
        processor.update(NoiseReduction.OFF, sensitivity = 100, inputVolume = 200)
        val buf = buffer(FloatArray(480) { 1000f })

        processor.processAudio(3, 160, buf)

        assertEquals(2000f, read(buf)[0], 0f)
    }

    @Test
    fun `should clip a boosted mic to 16-bit range`() {
        val processor = MicProcessor { null }
        processor.update(NoiseReduction.OFF, sensitivity = 100, inputVolume = 200)
        val buf = buffer(FloatArray(480) { 30000f })

        processor.processAudio(3, 160, buf)

        assertEquals(32767f, read(buf)[0], 0f)
    }

    @Test
    fun `should leave the mic untouched with noise reduction off, sensitivity 100 and volume 100`() {
        val processor = MicProcessor { error("no denoiser expected") }
        processor.update(NoiseReduction.OFF, sensitivity = 100, inputVolume = 100)
        val buf = buffer(FloatArray(480) { 1234f })

        processor.processAudio(3, 160, buf)

        assertEquals(1234f, read(buf)[479], 0f)
    }

    @Test
    fun `should denoise with the chosen engine and swap it when the mode changes`() {
        val made = mutableListOf<FakeDenoiser>()
        val processor = MicProcessor { mode -> FakeDenoiser(mode).also { made += it } }
        processor.update(NoiseReduction.STANDARD, sensitivity = 100, inputVolume = 100)
        val buf = buffer(FloatArray(480) { 1000f })
        processor.processAudio(3, 160, buf)
        assertEquals(500f, read(buf)[0], 0f)

        processor.update(NoiseReduction.STRONG, sensitivity = 100, inputVolume = 100)
        processor.processAudio(3, 160, buffer(FloatArray(480) { 1000f }))

        assertEquals(listOf(NoiseReduction.STANDARD, NoiseReduction.STRONG), made.map { it.tag })
        assertTrue("the replaced engine is closed", made[0].closed)
    }

    @Test
    fun `should close the engine when noise reduction is turned off`() {
        val made = mutableListOf<FakeDenoiser>()
        val processor = MicProcessor { mode -> FakeDenoiser(mode).also { made += it } }
        processor.update(NoiseReduction.STANDARD, sensitivity = 100, inputVolume = 100)
        processor.processAudio(3, 160, buffer(FloatArray(480)))

        processor.update(NoiseReduction.OFF, sensitivity = 100, inputVolume = 100)
        processor.processAudio(3, 160, buffer(FloatArray(480)))

        assertTrue(made.single().closed)
    }

    // RNNoise only runs at 48 kHz; at another rate the mic passes undenoised rather than garbled.
    @Test
    fun `should not denoise at a rate the engine was not built for`() {
        val made = mutableListOf<FakeDenoiser>()
        val processor = MicProcessor { mode -> FakeDenoiser(mode).also { made += it } }
        processor.update(NoiseReduction.STANDARD, sensitivity = 100, inputVolume = 100)
        processor.initializeAudioProcessing(16_000, 1)

        processor.processAudio(1, 160, buffer(FloatArray(160) { 1000f }))

        assertEquals(0, made.single().frames)
    }

    // Review 2026-12-09: release() ran on the main thread while a frame could still be inside the
    // engine (rnnoise_destroy / gtcrn_destroy under a running process call is a native crash).
    @Test
    fun `should not close the engine while a frame is inside it`() {
        val entered = CountDownLatch(1)
        val proceed = CountDownLatch(1)
        var closedWhileProcessing = false
        lateinit var engine: Denoiser
        engine = object : Denoiser {
            var closed = false
            override val frameSize = 480
            override fun process(frame: FloatArray) {
                entered.countDown()
                proceed.await(2, TimeUnit.SECONDS)
                closedWhileProcessing = closed
            }
            override fun close() { closed = true }
        }
        val processor = MicProcessor { engine }
        processor.update(NoiseReduction.STANDARD, sensitivity = 100, inputVolume = 100)

        val audio = Thread { processor.processAudio(3, 160, buffer(FloatArray(480))) }.apply { start() }
        assertTrue(entered.await(2, TimeUnit.SECONDS))
        val main = Thread { processor.release() }.apply { start() }
        Thread.sleep(100)
        proceed.countDown()
        audio.join(2_000)
        main.join(2_000)

        assertFalse("engine closed under a running frame", closedWhileProcessing)
    }

    @Test
    fun `should pass frames through untouched after release, making no new engine`() {
        val made = mutableListOf<FakeDenoiser>()
        val processor = MicProcessor { mode -> FakeDenoiser(mode).also { made += it } }
        processor.update(NoiseReduction.STANDARD, sensitivity = 100, inputVolume = 100)
        processor.processAudio(3, 160, buffer(FloatArray(480)))
        processor.release()

        val frame = buffer(FloatArray(480) { 1000f })
        processor.processAudio(3, 160, frame)

        assertEquals(1, made.size)
        assertEquals(1000f, read(frame)[0])
    }
}
