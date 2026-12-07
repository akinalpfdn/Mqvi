package net.mqvi.app.voice.dsp

/**
 * RNNoise from client/native/dsp/rnnoise (shiguredo/rnnoise 2022.1.0, the version the desktop app's
 * noise reduction is built from: @shiguredo/rnnoise-wasm 2022.2.0), through src/main/cpp. 480-sample
 * frames at 48 kHz, the size WebRTC hands the capture post-processor every 10 ms.
 */
class RnnoiseDenoiser : Denoiser {
    private var handle: Long = nativeCreate()

    override val frameSize: Int = nativeFrameSize()

    override fun process(frame: FloatArray) {
        if (handle != 0L) nativeProcess(handle, frame)
    }

    override fun close() {
        if (handle == 0L) return
        nativeDestroy(handle)
        handle = 0L
    }

    private companion object {
        init {
            System.loadLibrary("mqvi_dsp")
        }

        @JvmStatic external fun nativeCreate(): Long
        @JvmStatic external fun nativeFrameSize(): Int
        @JvmStatic external fun nativeProcess(handle: Long, frame: FloatArray)
        @JvmStatic external fun nativeDestroy(handle: Long)
    }
}
