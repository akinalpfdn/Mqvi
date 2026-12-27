package net.mqvi.app.voice

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class RoomCameraTrackTest {
    private var made = 0
    private val freed = mutableListOf<Any>()
    private val camera = RoomCameraTrack({ made++; Any() }, freed::add)

    @Test
    fun `should use the same track again after the room let go of it`() = runTest {
        val first = camera.get()
        assertSame(first, camera.get())
        assertEquals(1, made)
    }

    @Test
    fun `should free a track the room no longer holds`() = runTest {
        val track = camera.get()
        camera.leave(published = null)
        camera.leave(published = null)
        assertEquals(listOf(track), freed)
    }

    @Test
    fun `should leave a published track to the room`() = runTest {
        camera.leave(published = camera.get())
        assertEquals(emptyList<Any>(), freed)
        camera.get()
        assertEquals("the next room gets a track of its own", 2, made)
    }
}
