package net.mqvi.app.camera

import android.content.ContextWrapper
import livekit.org.webrtc.VideoFrame
import livekit.org.webrtc.VideoProcessor.FrameAdaptationParameters
import org.junit.Assert.assertEquals
import org.junit.Test

class CameraEffectProcessorTest {
    /** Remembers the size it was scaled to, which is all a frame is here. */
    private class Picture(private val w: Int, private val h: Int) : VideoFrame.Buffer {
        override fun getWidth() = w
        override fun getHeight() = h
        override fun toI420() = null
        override fun retain() = Unit
        override fun release() = Unit
        override fun cropAndScale(x: Int, y: Int, cropW: Int, cropH: Int, scaleW: Int, scaleH: Int) = Picture(scaleW, scaleH)
    }

    private val sent = mutableListOf<Int>()
    private val processor = CameraEffectProcessor(ContextWrapper(null), { null }, {}).apply {
        setSink { sent.add(it.buffer.height) }
        onCapturerStarted(true)
    }

    private fun capture(drop: Boolean) = processor.onFrameCaptured(
        VideoFrame(Picture(1280, 720), 0, 0L),
        FrameAdaptationParameters(0, 0, 1280, 720, 640, 360, 0L, drop),
    )

    /** On a weak line WebRTC shrinks the picture and leaves frames out; one of those in full size makes it jump. */
    @Test
    fun `should leave out the frames WebRTC wants dropped and shrink the others`() {
        capture(drop = false)
        capture(drop = true)
        capture(drop = false)
        assertEquals(listOf(360, 360), sent)
    }
}
