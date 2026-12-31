package net.mqvi.app.voice

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

@OptIn(ExperimentalCoroutinesApi::class)
class OwnCameraTest {
    private class Capture(val front: Boolean) {
        var freed = false
    }

    /** A phone and a room that behave like the real ones, and that fail the test on any misuse. */
    private class World : OwnCamera.Device<Capture> {
        val made = mutableListOf<Capture>()
        var published: Capture? = null
        var opening: CompletableDeferred<Unit>? = null
        var publishing: CompletableDeferred<Unit>? = null
        var refusesOpen = false
        var refusesPublish = false
        var shown: Capture? = null
        var lost = 0

        val live get() = made.filter { !it.freed }

        override suspend fun open(front: Boolean): Capture {
            opening?.await()
            check(!refusesOpen) { "camera in use" }
            assertEquals("two captures of one camera", 0, live.size)
            return Capture(front).also(made::add)
        }

        override suspend fun publish(track: Capture) {
            publishing?.await()
            check(!track.freed && !refusesPublish) { "not published" }
            published = track
        }

        override fun unpublish(track: Capture) {
            if (published === track) published = null
        }

        override fun isPublished(track: Capture) = published === track
        override fun turn(track: Capture, front: Boolean) = Unit

        override fun free(track: Capture) {
            if (track.freed) return
            assertTrue("freed under its renderer", shown !== track)
            unpublish(track)
            track.freed = true
        }
    }

    private val world = World()
    private fun TestScope.camera() = OwnCamera(backgroundScope, world, { world.shown = it }, { world.lost++ })

    @Test
    fun `should put the previewed capture itself on the air`() = runTest {
        val camera = camera()
        camera.openPreview()
        assertNull(world.published)
        camera.goOnAir()
        assertEquals(1, world.made.size)
        assertEquals(world.shown, world.published)
        camera.goOffAir()
        assertNull(world.published)
        assertEquals("the preview goes on", world.made.single(), world.shown)
        camera.closePreview()
        runCurrent()
        assertTrue(world.live.isEmpty())
    }

    /** The room frees a published track before it says that it closed. */
    @Test
    fun `should not free a camera a closing room has freed`() = runTest {
        val camera = camera()
        camera.goOnAir()
        world.published!!.freed = true
        world.published = null
        camera.leave()
        assertTrue(world.live.isEmpty())
    }

    @Test
    fun `should free a camera the room does not list when it closes`() = runTest {
        val camera = camera()
        camera.goOnAir()
        world.published = null
        camera.leave()
        assertTrue(world.live.isEmpty())
    }

    @Test
    fun `should not open a second capture while the room reconnects`() = runTest {
        val camera = camera()
        camera.goOnAir()
        val track = world.published
        world.published = null
        camera.openPreview()
        camera.roomChanged(allowed = true)
        runCurrent()
        assertEquals(track, world.shown)
        assertEquals(1, world.made.size)
    }

    @Test
    fun `should take back a camera a reconnect published again after it was turned off`() = runTest {
        val camera = camera()
        camera.openPreview()
        camera.goOnAir()
        val track = world.published
        world.published = null
        camera.goOffAir()
        world.published = track
        camera.roomChanged(allowed = true)
        runCurrent()
        assertNull(world.published)
    }

    @Test
    fun `should bring back a camera the room dropped when it is turned on again`() = runTest {
        val camera = camera()
        camera.goOnAir()
        world.published = null
        camera.goOnAir()
        assertEquals(world.made.single(), world.published)
    }

    @Test
    fun `should never go on the air when it was turned off while starting`() = runTest {
        world.publishing = CompletableDeferred()
        val camera = camera()
        val on = async { runCatching { camera.goOnAir() } }
        runCurrent()
        val off = launch { camera.goOffAir() }
        runCurrent()
        world.publishing!!.complete(Unit)
        assertTrue("turning it off is not an error", on.await().isSuccess)
        off.join()
        assertNull(world.published)
        assertTrue(world.live.isEmpty())
    }

    @Test
    fun `should not light the camera for a preview closed before its turn`() = runTest {
        world.publishing = CompletableDeferred()
        val camera = camera()
        launch { camera.goOnAir() }
        runCurrent()
        launch { camera.goOffAir() }
        launch { camera.openPreview() }
        runCurrent()
        camera.closePreview()
        world.publishing!!.complete(Unit)
        runCurrent()
        assertTrue(world.live.isEmpty())
        assertEquals(1, world.made.size)
    }

    @Test
    fun `should open the way it last looked`() = runTest {
        val camera = camera()
        camera.goOnAir()
        camera.flip()
        camera.goOffAir()
        camera.openPreview()
        assertFalse(world.shown!!.front)
        assertFalse(camera.front)
    }

    @Test
    fun `should tell each caller about its own failure`() = runTest {
        val camera = camera()
        world.refusesOpen = true
        assertTrue(runCatching { camera.openPreview() }.isFailure)
        assertTrue(runCatching { camera.goOnAir() }.isFailure)
        world.refusesOpen = false
        world.refusesPublish = true
        camera.openPreview()
        assertTrue(runCatching { camera.goOnAir() }.isFailure)
        assertEquals("the preview survives", world.live.single(), world.shown)
        assertEquals(0, world.lost)
    }

    @Test
    fun `should leave nothing behind when the room goes in the middle of a step`() = runTest {
        for (stop in listOf("open", "publish")) {
            val gate = CompletableDeferred<Unit>()
            world.opening = gate.takeIf { stop == "open" }
            world.publishing = gate.takeIf { stop == "publish" }
            val camera = camera()
            val on = async { runCatching { camera.goOnAir() } }
            runCurrent()
            camera.leave()
            gate.complete(Unit)
            on.await()
            assertTrue(stop, world.live.isEmpty())
            assertNull(stop, world.published)
        }
    }

    /** The app's own photo screen needs the camera while a call has it. */
    @Test
    fun `should let go of the camera while it is lent and go on where it was`() = runTest {
        val camera = camera()
        camera.goOnAir()
        camera.lend()
        assertTrue("free before the other opens it", world.live.isEmpty())
        assertNull(world.published)
        assertTrue("others will see it again", camera.isPaused)
        camera.takeBack()
        assertEquals(world.live.single(), world.published)
        assertFalse(camera.isPaused)
    }

    @Test
    fun `should not light a camera that was turned off, or a room that went, while it was lent`() = runTest {
        val camera = camera()
        camera.goOnAir()
        camera.lend()
        camera.goOffAir()
        assertFalse(camera.isPaused)
        camera.takeBack()
        assertTrue(world.live.isEmpty())

        camera.goOnAir()
        camera.lend()
        camera.roomChanged(allowed = false)
        camera.takeBack()
        assertTrue("the right to it is gone", world.live.isEmpty())

        camera.goOnAir()
        camera.lend()
        camera.leave()
        camera.takeBack()
        assertTrue(world.live.isEmpty())
    }

    @Test
    fun `should wait with a camera asked for while it is lent`() = runTest {
        val camera = camera()
        camera.lend()
        camera.goOnAir()
        assertTrue(world.live.isEmpty())
        assertTrue(camera.isPaused)
        camera.takeBack()
        assertEquals(world.live.single(), world.published)
    }

    @Test
    fun `should say when the camera does not come back`() = runTest {
        val camera = camera()
        camera.goOnAir()
        camera.lend()
        world.refusesOpen = true
        assertTrue(runCatching { camera.takeBack() }.isFailure)
        assertFalse(camera.isPaused)
        assertTrue(world.live.isEmpty())
    }

    @Test
    fun `should be free when lending it returns, also in the middle of an open`() = runTest {
        world.opening = CompletableDeferred()
        val camera = camera()
        val on = async { runCatching { camera.goOnAir() } }
        runCurrent()
        val lent = async { camera.lend(); world.live.size }
        runCurrent()
        assertFalse(lent.isCompleted)
        world.opening!!.complete(Unit)
        assertEquals(0, lent.await())
        assertTrue("not a failure of the call", on.await().isSuccess)
    }

    /** Anything, in any order, with the steps cut anywhere: afterwards the camera is what was last asked for. */
    @Test
    fun `should end where the last wishes point after any sequence`() = runTest {
        repeat(3_000) { seed ->
            val random = Random(seed)
            val world = World()
            val camera = OwnCamera(backgroundScope, world, { world.shown = it }, { world.lost++ })
            var onAir = false
            var preview = false
            var lent = false
            // Asked at once, as the page does; only the work behind it waits.
            fun ask(wish: suspend () -> Unit) = launch(start = CoroutineStart.UNDISPATCHED) { wish() }
            repeat(12) {
                if (random.nextInt(4) == 0 && world.opening?.isActive != true) world.opening = CompletableDeferred()
                if (random.nextInt(4) == 0 && world.publishing?.isActive != true) world.publishing = CompletableDeferred()
                when (random.nextInt(9)) {
                    0, 1 -> { onAir = true; ask { camera.goOnAir() } }
                    2 -> { onAir = false; ask { camera.goOffAir() } }
                    3 -> { preview = true; ask { camera.openPreview() } }
                    4 -> { preview = false; camera.closePreview() }
                    5 -> camera.roomChanged(allowed = true)
                    7 -> { lent = true; ask { camera.lend() } }
                    8 -> { lent = false; ask { camera.takeBack() } }
                    // A reconnect empties the room's list and fills it again.
                    6 -> world.published?.let { track ->
                        world.published = null
                        camera.roomChanged(allowed = true)
                        yield()
                        if (!track.freed && world.published == null) world.published = track
                        camera.roomChanged(allowed = true)
                    }
                }
                if (random.nextBoolean()) runCurrent()
                if (random.nextBoolean()) { world.opening?.complete(Unit); world.publishing?.complete(Unit) }
            }
            world.opening?.complete(Unit)
            world.publishing?.complete(Unit)
            runCurrent()
            assertEquals("seed $seed on the air", onAir && !lent, world.published != null)
            assertEquals("seed $seed paused", onAir && lent, camera.isPaused)
            assertEquals("seed $seed preview", preview && !lent, world.shown != null)
            assertEquals("seed $seed captures", if ((onAir || preview) && !lent) 1 else 0, world.live.size)
            camera.leave()
            runCurrent()
            assertTrue("seed $seed freed", world.live.isEmpty())
        }
    }
}
