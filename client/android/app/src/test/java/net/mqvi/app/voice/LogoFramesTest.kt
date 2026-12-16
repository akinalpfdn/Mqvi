package net.mqvi.app.voice

import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LogoFramesTest {
    @Test
    fun sharedLogoMorphsAndLoopsWithoutAJump() {
        val frames = LogoFrames(File("../../src/assets/mqvi-loader.svg").readText())
        assertTrue(frames.points.any { !it.contentEquals(frames.points.first()) })
        assertArrayEquals(frames.points.first(), frames.points.last(), 0f)
        assertTrue(frames.widths.first() == frames.widths.last())
    }
}
