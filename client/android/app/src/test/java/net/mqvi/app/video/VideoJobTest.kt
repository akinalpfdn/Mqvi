package net.mqvi.app.video

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.IOException

class VideoJobTest {
    @get:Rule
    val folder = TemporaryFolder()

    /** Where a pixel of the source comes out, by way of OpenGL's numbers. */
    private fun PixelMove.through(x: Float, y: Float, width: Float, height: Float, outWidth: Float, outHeight: Float): FloatArray {
        val m = forGl(width, height, outWidth, outHeight)
        val glX = 2 * x / width - 1
        val glY = 1 - 2 * y / height
        val outX = m[0] * glX + m[1] * glY + m[2]
        val outY = m[3] * glX + m[4] * glY + m[5]
        return floatArrayOf((outX + 1) / 2 * outWidth, (1 - outY) / 2 * outHeight)
    }

    @Test
    fun `should leave a video alone that nothing was done to`() {
        assertArrayEquals(floatArrayOf(1f, 0f, 0f, 0f, 1f, 0f, 0f, 0f, 1f), PixelMove(1f, 0f, 0f, 1f, 0f, 0f).forGl(320f, 160f, 320f, 160f), 1e-5f)
    }

    @Test
    fun `should bring each pixel where the page has it, turned, cut and mirrored`() {
        val moves = listOf(
            PixelMove(0f, 0.5f, -0.5f, 0f, 80f, 0f) to (80f to 160f),
            PixelMove(1f, 0f, 0f, 1f, -160f, -80f) to (160f to 80f),
            PixelMove(-0.9f, 0.3f, 0.2f, 1.1f, 300f, -12f) to (240f to 100f),
        )
        for ((move, out) in moves) for ((x, y) in listOf(0f to 0f, 320f to 0f, 100f to 50f, 320f to 160f)) {
            val wanted = floatArrayOf(move.a * x + move.c * y + move.e, move.b * x + move.d * y + move.f)
            assertArrayEquals(wanted, move.through(x, y, 320f, 160f, out.first, out.second), 1e-2f)
        }
    }

    @Test
    fun `should show each frame for its time, and begin again`() {
        val clock = FrameClock(listOf(200, 50, 0))
        assertEquals(listOf(0, 0, 1, 2, 2, 0), listOf(-5L, 199_999L, 200_000L, 250_000L, 349_999L, 350_000L).map(clock::frameAt))
    }

    @Test
    fun `should give back each frame alone, in the order they were put in`() {
        val file = folder.newFile()
        val frames = listOf(byteArrayOf(1, 2, 3), byteArrayOf(4), ByteArray(5000) { it.toByte() })
        frames.forEachIndexed { index, frame -> FrameFile.add(file, 40 + index, frame) }
        val read = FrameFile(file)
        assertEquals(listOf(40, 41, 42), read.delaysMs)
        for (index in listOf(2, 0, 1)) assertArrayEquals(frames[index], read.read(index))
    }

    @Test
    fun `should refuse a file whose last frame is cut off, or that has none`() {
        val file = folder.newFile()
        assertThrows(IOException::class.java) { FrameFile(file) }
        FrameFile.add(file, 40, ByteArray(100))
        file.writeBytes(file.readBytes().copyOf(60))
        assertThrows(IOException::class.java) { FrameFile(file) }
    }
}
