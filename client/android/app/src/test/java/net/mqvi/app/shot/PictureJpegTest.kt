package net.mqvi.app.shot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PictureJpegTest {
    @Test
    fun `should leave a small picture its size and bring a huge one within the pixels asked for`() {
        assertEquals(1.0, PictureJpeg.scaleFor(4000, 3000, 16_000_000), 0.0)
        val scale = PictureJpeg.scaleFor(16320, 12240, 16_000_000)
        assertTrue((16320 * scale).toInt().toLong() * (12240 * scale).toInt() <= 16_000_000)
        assertEquals(4618.0, 16320 * scale, 1.0)
    }
}
