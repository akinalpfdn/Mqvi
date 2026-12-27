package net.mqvi.app.camera

import android.graphics.Bitmap
import android.graphics.Color
import android.opengl.GLES20
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.livekit.android.LiveKit
import livekit.org.webrtc.EglBase
import livekit.org.webrtc.GlTextureFrameBuffer
import livekit.org.webrtc.JavaI420Buffer
import livekit.org.webrtc.VideoFrame
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.nio.ByteBuffer
import kotlin.math.abs

/** Draws on the phone's own graphics card. The person is the left half of the upright picture. */
@RunWith(AndroidJUnit4::class)
class BackgroundRendererTest {
    private class HalfMask : PersonSegmenter {
        override fun mask(rgba: ByteBuffer): ByteBuffer {
            val size = PersonSegmenter.SIZE
            val mask = ByteBuffer.allocateDirect(size * size)
            for (i in 0 until size * size) mask.put(if (i % size < size / 2) -1 else 0)
            mask.rewind()
            return mask
        }

        override fun close() = Unit
    }

    private lateinit var egl: EglBase
    private lateinit var renderer: BackgroundRenderer
    private lateinit var target: GlTextureFrameBuffer
    private val green = CameraBackground.Image(solid(160, 90, Color.GREEN), solid(90, 160, Color.BLUE))

    @Before
    fun open() {
        // Frames live in WebRTC's own memory.
        LiveKit.init(InstrumentationRegistry.getInstrumentation().targetContext)
        egl = EglBase.create(null, EglBase.CONFIG_PIXEL_BUFFER).apply {
            createDummyPbufferSurface()
            makeCurrent()
        }
        renderer = BackgroundRenderer(HalfMask())
        target = GlTextureFrameBuffer(GLES20.GL_RGBA)
    }

    @After
    fun close() {
        renderer.release()
        target.release()
        egl.release()
    }

    @Test
    fun shouldKeepThePersonAndReplaceTheRoom() {
        draw(frame(0) { x, _ -> if (x < 160) RED else GRAY }, green)
        assertColor(RED, at(60, 90), "person")
        assertColor(Color.GREEN, at(260, 90), "room")
    }

    /** The camera's picture lies on its side while the phone is upright. */
    @Test
    fun shouldTurnTheFrameUprightAndUseThePortraitRoom() {
        // Turned clockwise, the frame's bottom half becomes the upright left half.
        draw(frame(90) { _, y -> if (y >= 90) RED else GRAY }, green)
        assertEquals(180 to 320, target.width to target.height)
        assertColor(RED, at(40, 160), "person at 90")
        assertColor(Color.BLUE, at(140, 160), "room at 90")
        draw(frame(270) { _, y -> if (y < 90) RED else GRAY }, green)
        assertColor(RED, at(40, 160), "person at 270")
        assertColor(Color.BLUE, at(140, 160), "room at 270")
    }

    @Test
    fun shouldShowTheRoomPictureTheRightWayUp() {
        val picture = solid(160, 90, Color.GREEN).apply {
            for (y in 0 until 45) for (x in 0 until 160) setPixel(x, y, Color.BLUE)
        }
        draw(frame(0) { _, _ -> GRAY }, CameraBackground.Image(picture, picture))
        assertColor(Color.BLUE, at(260, 30), "top")
        assertColor(Color.GREEN, at(260, 150), "bottom")
    }

    @Test
    fun shouldBlurTheRoomWithoutSpreadingThePersonIntoIt() {
        draw(frame(0) { x, y -> if (x < 160) RED else if (y / 4 % 2 == 0) Color.BLACK else Color.WHITE }, CameraBackground.Blur)
        val stripes = (60 until 120).map { Color.green(at(260, it)) }
        assertTrue("stripes 4 pixels wide must melt: $stripes", stripes.max() - stripes.min() < 90)
        val edge = at(170, 90)
        assertTrue("red glows out of the person", Color.red(edge) - Color.green(edge) < 40)
    }

    @Test
    fun shouldKeepAnEvenRoomEvenRightUpToThePerson() {
        draw(frame(0) { x, _ -> if (x < 160) RED else GRAY }, CameraBackground.Blur)
        for (x in listOf(168, 180, 300)) assertColor(GRAY, at(x, 90), "room at $x")
    }

    @Test
    fun shouldLoadTheModelAndFindNobodyInAnEmptyPicture() {
        ModelSegmenter(InstrumentationRegistry.getInstrumentation().targetContext).use { model ->
            val size = PersonSegmenter.SIZE
            val empty = ByteBuffer.allocateDirect(size * size * 4)
            for (i in 0 until size * size) empty.putInt(Color.GRAY)
            val mask = model.mask(empty)
            val most = (0 until size * size).maxOf { mask.get(it).toInt() and 0xff }
            assertTrue("most certain pixel $most", most < 128)
            val start = System.nanoTime()
            repeat(20) { model.mask(empty) }
            android.util.Log.i("CameraEffectTest", "model ${(System.nanoTime() - start) / 20e6} ms")
        }
    }

    private fun draw(frame: VideoFrame, background: CameraBackground) {
        renderer.draw(frame, background, target)
        frame.release()
    }

    /** A 320x180 frame as the camera delivers it. */
    private fun frame(rotation: Int, color: (Int, Int) -> Int): VideoFrame {
        val buffer = JavaI420Buffer.allocate(320, 180)
        for (y in 0 until 180) for (x in 0 until 320) {
            val c = color(x, y)
            val luma = 16 + .257 * Color.red(c) + .504 * Color.green(c) + .098 * Color.blue(c)
            buffer.dataY.put(y * buffer.strideY + x, luma.toInt().toByte())
            if (x % 2 != 0 || y % 2 != 0) continue
            val u = 128 - .148 * Color.red(c) - .291 * Color.green(c) + .439 * Color.blue(c)
            val v = 128 + .439 * Color.red(c) - .368 * Color.green(c) - .071 * Color.blue(c)
            buffer.dataU.put(y / 2 * buffer.strideU + x / 2, u.toInt().toByte())
            buffer.dataV.put(y / 2 * buffer.strideV + x / 2, v.toInt().toByte())
        }
        return VideoFrame(buffer, rotation, 0)
    }

    /** A pixel of the result, counted from the top left. */
    private fun at(x: Int, y: Int): Int {
        val pixel = ByteBuffer.allocateDirect(4)
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, target.frameBufferId)
        GLES20.glReadPixels(x, target.height - 1 - y, 1, 1, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, pixel)
        return Color.rgb(pixel.get(0).toInt() and 0xff, pixel.get(1).toInt() and 0xff, pixel.get(2).toInt() and 0xff)
    }

    private fun assertColor(want: Int, got: Int, note: String) {
        val off = listOf(Color.red(want) - Color.red(got), Color.green(want) - Color.green(got), Color.blue(want) - Color.blue(got))
        assertTrue("$note: want ${Integer.toHexString(want)}, got ${Integer.toHexString(got)}", off.all { abs(it) <= 14 })
    }

    private fun solid(width: Int, height: Int, color: Int): Bitmap =
        Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }

    private companion object {
        val RED = Color.rgb(200, 40, 40)
        val GRAY = Color.rgb(120, 120, 120)
    }
}
