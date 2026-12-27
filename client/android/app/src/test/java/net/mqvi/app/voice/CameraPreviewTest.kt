package net.mqvi.app.voice

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class CameraPreviewTest {
    private var made = CompletableDeferred("own")
    private val started = mutableListOf<String>()
    private val freed = mutableListOf<String>()
    private var shown: String? = null
    private val preview = CameraPreview({ made.await() }, started::add, freed::add) { shown = it }

    @Test
    fun `should show the published camera instead of a second capture`() = runTest {
        preview.open("published")
        assertEquals("published", shown)
        assertEquals(emptyList<String>(), started)
    }

    /** Somebody's microphone going on or off is enough to ask. */
    @Test
    fun `should not start over when the room changes while it opens`() = runTest {
        made = CompletableDeferred()
        val opening = async { preview.open(null) }
        runCurrent()
        assertFalse(preview.follow(null))
        made.complete("own")
        opening.await()
        assertEquals("own", shown)
        assertEquals(listOf("own"), started)
        assertFalse(preview.follow(null))
    }

    @Test
    fun `should free a capture that arrives after it closed`() = runTest {
        made = CompletableDeferred()
        val opening = async { runCatching { preview.open(null) } }
        runCurrent()
        preview.close()
        made.complete("own")
        assertTrue(opening.await().isFailure)
        assertEquals(listOf("own"), freed)
        assertEquals(null, shown)
    }

    @Test
    fun `should ask for a capture when the published camera goes off or cannot start`() = runTest {
        preview.open("published")
        assertTrue(preview.follow(null))
        preview.open(null)
        preview.release()
        assertEquals(listOf("own"), freed)
        assertTrue("the room took the camera but published nothing", preview.follow(null))
    }

    @Test
    fun `should ignore the room once closed`() = runTest {
        preview.open(null)
        preview.close()
        assertFalse(preview.follow("published"))
        assertEquals(null, shown)
    }
}
