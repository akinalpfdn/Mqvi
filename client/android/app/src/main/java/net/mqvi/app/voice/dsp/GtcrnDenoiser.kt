package net.mqvi.app.voice.dsp

/**
 * GTCRN from client/native/dsp/gtcrn (sapphi-red/gtcrn-wasm v0.0.3, the build the desktop app's
 * "strong" noise reduction uses), through src/main/cpp. The engine takes 768-sample hops at 48 kHz in
 * -1..1; WebRTC hands 480-sample frames in 16-bit range, so the samples are rescaled and the hops
 * adapted (HopAdapter, 16 ms of delay).
 */
class GtcrnDenoiser : Denoiser {
    private var handle: Long = nativeCreate()
    private val hop = nativeHopSize()
    private val adapter = HopAdapter(hop) { input, output ->
        for (i in 0 until hop) input[i] /= VadGate.FULL_SCALE
        if (handle != 0L) nativeProcess(handle, input, output) else input.copyInto(output)
        for (i in 0 until hop) output[i] *= VadGate.FULL_SCALE
    }

    override val frameSize: Int = WEBRTC_FRAME

    override fun process(frame: FloatArray) {
        adapter.process(frame, frameSize)
    }

    override fun close() {
        if (handle == 0L) return
        nativeDestroy(handle)
        handle = 0L
    }

    private companion object {
        /** 10 ms at 48 kHz: what WebRTC hands the capture post-processor. */
        const val WEBRTC_FRAME = 480

        init {
            System.loadLibrary("mqvi_dsp")
        }

        @JvmStatic external fun nativeCreate(): Long
        @JvmStatic external fun nativeHopSize(): Int
        @JvmStatic external fun nativeProcess(handle: Long, input: FloatArray, output: FloatArray)
        @JvmStatic external fun nativeDestroy(handle: Long)
    }
}
