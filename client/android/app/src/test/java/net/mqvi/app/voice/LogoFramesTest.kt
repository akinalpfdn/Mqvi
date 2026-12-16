package net.mqvi.app.voice

import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LogoFramesTest {
    @Test
    fun skipsOnlyUnchangedFramesInAllFourBeats() {
        val frames = LogoFrames(File("../../src/assets/mqvi-loader.svg").readText())
        for (i in 0 until 4) {
            val start = i / 4f
            val index = frames.times.indexOfFirst { it == start }
            assertArrayEquals(frames.points[index], frames.points[index + 1], 0f)
            assertEquals(frames.widths[index], frames.widths[index + 1], 0f)
            assertEquals(start + frames.beats[1] / 4f, frames.times[index + 1], .000001f)
            assertEquals(start, frames.sampleTime(start + .08f), 0f)
            assertEquals(start + .1f, frames.sampleTime(start + .1f), 0f)
        }
    }

    @Test
    fun sharedLogoMorphsAndLoopsWithoutAJump() {
        val frames = LogoFrames(File("../../src/assets/mqvi-loader.svg").readText())
        assertTrue(frames.points.any { !it.contentEquals(frames.points.first()) })
        assertArrayEquals(frames.points.first(), frames.points.last(), 0f)
        assertTrue(frames.widths.first() == frames.widths.last())
    }
}
