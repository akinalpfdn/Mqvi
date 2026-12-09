package net.mqvi.app.voice.dsp

import io.livekit.android.audio.AudioProcessorInterface
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer

/**
 * The mic chain of the desktop app (DenoiseProcessorBase: input volume → noise reduction →
 * sensitivity gate), as LiveKit's capture post-processor. WebRTC calls it every 10 ms on its audio
 * thread, after its own echo cancellation, noise suppression and gain control, with channel 0 of the
 * capture as full-band floats in 16-bit range (webrtc-sdk ExternalAudioProcessor::Process: 480
 * samples at 48 kHz).
 *
 * Settings come from the page on the main thread through volatiles and apply from the next frame.
 * The denoiser is created and swapped on the audio thread; [release] closes it from the main thread
 * under the same lock as a frame, so a frame still running (an audio thread that outlived the
 * device module's join timeout) never meets a destroyed engine.
 */
class MicProcessor(
    private val createDenoiser: (NoiseReduction) -> Denoiser? = ::defaultDenoiser,
) : AudioProcessorInterface {

    @Volatile private var mode = NoiseReduction.OFF
    @Volatile private var gain = 1f
    @Volatile private var threshold = 0f

    private val lock = Any()
    // Under [lock]: once released, frames pass through and no engine is made again.
    private var released = false

    // Audio thread only.
    private var sampleRate = 48_000
    private var denoiser: Denoiser? = null
    private var denoiserMode = NoiseReduction.OFF
    private val gate = VadGate()
    private var frame = FloatArray(0)
    private var source: ByteBuffer? = null
    private var view: FloatBuffer? = null

    /** [inputVolume] in percent (0..200), [sensitivity] 0..100 (100 = no gate). */
    fun update(mode: NoiseReduction, sensitivity: Int, inputVolume: Int) {
        this.mode = mode
        gain = inputVolume.coerceIn(0, MAX_INPUT_VOLUME) / 100f
        threshold = VadGate.thresholdFor(sensitivity)
    }

    override fun isEnabled(): Boolean = true

    override fun getName(): String = "mqvi-mic"

    override fun initializeAudioProcessing(sampleRateHz: Int, numChannels: Int) {
        sampleRate = sampleRateHz
        gate.reset()
    }

    override fun resetAudioProcessing(newRate: Int) {
        sampleRate = newRate
        gate.reset()
    }

    override fun processAudio(numBands: Int, numFrames: Int, buffer: ByteBuffer): Unit = synchronized(lock) {
        if (released) return
        val floats = floatView(buffer)
        val count = floats.remaining()
        if (count == 0) return
        if (frame.size < count) frame = FloatArray(count)
        val start = floats.position()
        floats.get(frame, 0, count)

        val gain = gain
        if (gain != 1f) {
            for (i in 0 until count) frame[i] = (frame[i] * gain).coerceIn(-VadGate.FULL_SCALE, VadGate.FULL_SCALE - 1f)
        }
        denoiserFor(mode)?.let { if (sampleRate == DENOISE_RATE && count == it.frameSize) it.process(frame) }
        gate.process(frame, count, threshold)

        floats.position(start)
        floats.put(frame, 0, count)
        floats.position(start)
    }

    /** Closes the denoiser for good; call when the engine that owns this processor goes away. */
    fun release(): Unit = synchronized(lock) {
        released = true
        denoiser?.close()
        denoiser = null
        denoiserMode = NoiseReduction.OFF
    }

    private fun denoiserFor(wanted: NoiseReduction): Denoiser? {
        if (wanted != denoiserMode) {
            denoiser?.close()
            denoiser = if (wanted == NoiseReduction.OFF) null else createDenoiser(wanted)
            denoiserMode = wanted
        }
        return denoiser
    }

    /** webrtc-sdk hands the same buffer every frame; its float view is made once. */
    private fun floatView(buffer: ByteBuffer): FloatBuffer {
        val cached = view
        if (buffer === source && cached != null) {
            cached.rewind()
            return cached
        }
        val fresh = buffer.order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
        source = buffer
        view = fresh
        return fresh
    }

    companion object {
        const val MAX_INPUT_VOLUME = 200
        const val DENOISE_RATE = 48_000

        /** The desktop app's engines: RNNoise for standard, GTCRN for strong. */
        fun defaultDenoiser(mode: NoiseReduction): Denoiser? = when (mode) {
            NoiseReduction.OFF -> null
            NoiseReduction.STANDARD -> RnnoiseDenoiser()
            NoiseReduction.STRONG -> GtcrnDenoiser()
        }
    }
}
