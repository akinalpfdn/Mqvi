package net.mqvi.app.shot

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.random.Random

@OptIn(ExperimentalCoroutinesApi::class)
class ShotCameraTest {
    private class Capture(var front: Boolean) {
        var freed = false
    }

    /** A phone and a call that behave like the real ones, and that fail the test on any misuse. */
    private class World : ShotCamera.Device<Capture>, ShotCamera.Call, ShotCamera.Listener {
        val made = mutableListOf<Capture>()
        var opening: CompletableDeferred<Unit>? = null
        var taking: CompletableDeferred<Unit>? = null
        var refusesNext = false
        var refusesOpen = false
        var refusesTurn = false
        var refusesCall = false
        var lent = false
        var files = 0
        val kept = mutableListOf<Pair<Shot?, Ending>>()
        var ready: Lens? = null
        var failures = 0
        var recording: ((Shot?, Ending) -> Unit)? = null
        var finishing: CompletableDeferred<Unit>? = null
        var busy = false

        val live get() = made.filter { !it.freed }

        override suspend fun open(front: Boolean): Capture {
            assertTrue("opened while the call has the camera", lent)
            opening?.await()
            check(!refusesOpen && !refusesNext.also { refusesNext = false }) { "camera in use" }
            assertEquals("two captures of one camera", 0, live.size)
            return Capture(front).also(made::add)
        }

        override suspend fun turn(camera: Capture, front: Boolean) {
            assertFalse("turned under a photo", busy)
            check(!camera.freed && !refusesTurn) { "no such camera" }
            camera.front = front
        }

        override fun free(camera: Capture) {
            assertFalse("freed twice", camera.freed)
            assertFalse("freed under a photo", busy)
            assertNull("freed under a recording", recording)
            camera.freed = true
        }

        override fun lens(camera: Capture) = Lens(camera.front, canTurn = true, hasFlash = !camera.front, minZoom = 1f, maxZoom = 8f)

        override suspend fun take(camera: Capture): Shot {
            busy = true
            taking?.await()
            busy = false
            check(!camera.freed)
            files++
            return Shot(File("photo"), 1080, 1920)
        }

        override fun record(camera: Capture, sound: Boolean, maxBytes: Long, ended: (Shot?, Ending) -> Unit): ShotCamera.Recording {
            files++
            recording = ended
            return ShotCamera.Recording { if (finishing == null) end(Ending.ASKED) }
        }

        fun end(ending: Ending, playable: Boolean = true) {
            val ended = recording ?: return
            recording = null
            if (!playable) files--
            ended(if (playable) Shot(File("video"), 1080, 1920, 1000) else null, ending)
        }

        override fun discard(shot: Shot) {
            files--
        }

        override suspend fun lend() {
            lent = true
        }

        override suspend fun takeBack() {
            assertTrue("given back while it is held", live.isEmpty())
            lent = false
            check(!refusesCall) { "camera gone" }
        }

        override fun onReady(lens: Lens) {
            ready = lens
        }

        override fun onFailed() {
            failures++
        }

        override fun onRecorded(shot: Shot?, ending: Ending) {
            kept += shot to ending
        }
    }

    private val world = World()
    private fun TestScope.camera(world: World = this@ShotCameraTest.world) = ShotCamera(backgroundScope, world, world, world)

    @Test
    fun `should take the camera from the call and give it back when it is free again`() = runTest {
        val camera = camera()
        camera.open(front = false)
        assertTrue(world.lent)
        assertEquals(1, world.live.size)
        camera.close()
        assertTrue(world.live.isEmpty())
        assertFalse(world.lent)
    }

    @Test
    fun `should say when the call does not get its camera back, once`() = runTest {
        val camera = camera()
        camera.open(front = false)
        world.refusesCall = true
        assertTrue(runCatching { camera.close() }.isFailure)
        assertTrue(runCatching { camera.close() }.isSuccess)
    }

    @Test
    fun `should not open for a screen that went while the user was asked`() = runTest {
        val camera = camera()
        val question = CompletableDeferred<Unit>()
        var shown = false
        val opening = async { runCatching { camera.open(front = false, admit = { question.await() }) { shown = true } } }
        runCurrent()
        camera.close()
        question.complete(Unit)
        assertTrue(opening.await().isFailure)
        assertEquals(listOf(0, false, false), listOf(world.made.size, world.lent, shown))
    }

    @Test
    fun `should open only for the last of two that asked`() = runTest {
        val camera = camera()
        val question = CompletableDeferred<Unit>()
        val first = async { runCatching { camera.open(front = false, admit = { question.await() }) } }
        runCurrent()
        camera.close()
        val second = async { runCatching { camera.open(front = true, admit = { question.await() }) } }
        runCurrent()
        question.complete(Unit)
        assertTrue(first.await().isFailure)
        assertTrue(second.await().isSuccess)
        assertEquals(listOf(true), world.live.map { it.front })
    }

    @Test
    fun `should leave nothing open when it is closed while opening`() = runTest {
        world.opening = CompletableDeferred()
        val camera = camera()
        val opening = async { runCatching { camera.open(front = false) } }
        runCurrent()
        val closing = async { camera.close() }
        runCurrent()
        world.opening!!.complete(Unit)
        closing.await()
        assertTrue("closing it is not an error", opening.await().isSuccess)
        assertTrue(world.live.isEmpty())
        assertFalse(world.lent)
        assertNull("a closing screen hears nothing more", world.ready)
    }

    @Test
    fun `should open a camera of its own for a screen that comes while the last one is busy`() = runTest {
        val camera = camera()
        camera.open(front = false)
        world.taking = CompletableDeferred()
        val photo = async { runCatching { camera.take() } }
        runCurrent()
        val closing = launch { camera.close() }
        runCurrent()
        world.ready = null
        val opening = launch { camera.open(front = false) }
        runCurrent()
        world.taking!!.complete(Unit)
        opening.join()
        closing.join()
        assertTrue(photo.await().isFailure)
        assertNotNull("the new screen has to hear of its camera", world.ready)
        assertEquals(listOf(2, 1), listOf(world.made.size, world.live.size))
        assertEquals("the photo was the closed screen's", 0, world.files)
    }

    @Test
    fun `should not blame the next screen for a camera that did not open for the last`() = runTest {
        val camera = camera()
        world.opening = CompletableDeferred()
        world.refusesNext = true
        val first = async { runCatching { camera.open(front = false) } }
        runCurrent()
        val closing = launch { camera.close() }
        runCurrent()
        val second = async { runCatching { camera.open(front = true) } }
        runCurrent()
        world.opening!!.complete(Unit)
        first.await()
        closing.join()
        assertTrue(second.await().isSuccess)
        assertEquals(0, world.failures)
        assertEquals(listOf(true), world.live.map { it.front })
    }

    @Test
    fun `should not go on with the recording of a closed screen in the next one`() = runTest {
        val camera = camera()
        camera.open(front = false)
        camera.startRecording(sound = true, maxBytes = 1)
        world.taking = CompletableDeferred()
        launch { runCatching { camera.take() } }
        runCurrent()
        val closing = launch { camera.close() }
        runCurrent()
        val opening = launch { camera.open(front = false) }
        runCurrent()
        world.taking!!.complete(Unit)
        opening.join()
        closing.join()
        assertNull(world.recording)
        assertTrue(world.kept.isEmpty())
        assertEquals(listOf(0, 1), listOf(world.files, world.live.size))
    }

    @Test
    fun `should let the camera go in the background and open it again the same way`() = runTest {
        val camera = camera()
        camera.open(front = true)
        camera.setVisible(false)
        runCurrent()
        assertTrue(world.live.isEmpty())
        assertTrue("the call does not light its camera behind the screen", world.lent)
        world.ready = null
        camera.setVisible(true)
        runCurrent()
        assertTrue(world.live.single().front)
        assertNotNull(world.ready)
    }

    @Test
    fun `should keep a recording that the background cuts, and drop one the user closes`() = runTest {
        val camera = camera()
        camera.open(front = false)
        camera.startRecording(sound = true, maxBytes = 1)
        camera.setVisible(false)
        runCurrent()
        assertEquals(1, world.kept.size)
        assertEquals(1, world.files)

        camera.setVisible(true)
        runCurrent()
        camera.startRecording(sound = true, maxBytes = 1)
        camera.close()
        assertEquals("nothing new to the page", 1, world.kept.size)
        assertEquals("its file is gone", 1, world.files)
    }

    @Test
    fun `should free the camera only once the recording is whole`() = runTest {
        val camera = camera()
        camera.open(front = false)
        camera.startRecording(sound = true, maxBytes = 1)
        world.finishing = CompletableDeferred()
        camera.setVisible(false)
        runCurrent()
        assertEquals(1, world.live.size)
        world.end(Ending.ASKED)
        runCurrent()
        assertTrue(world.live.isEmpty())
    }

    @Test
    fun `should finish a photo before turning and drop it when the screen closes`() = runTest {
        val camera = camera()
        camera.open(front = false)
        world.taking = CompletableDeferred()
        val photo = async { runCatching { camera.take() } }
        runCurrent()
        val turned = launch { camera.turnTo(front = true) }
        runCurrent()
        assertFalse(world.live.single().front)
        world.taking!!.complete(Unit)
        assertTrue(photo.await().isSuccess)
        turned.join()
        assertTrue(world.live.single().front)

        world.taking = CompletableDeferred()
        val late = async { runCatching { camera.take() } }
        runCurrent()
        val closing = launch { camera.close() }
        runCurrent()
        world.taking!!.complete(Unit)
        assertTrue(late.await().isFailure)
        closing.join()
        assertEquals("only the first is left", 1, world.files)
    }

    @Test
    fun `should turn while recording and wait with a changed box`() = runTest {
        val camera = camera()
        camera.open(front = false)
        camera.startRecording(sound = true, maxBytes = 1)
        camera.turnTo(front = true)
        assertTrue(world.live.single().front)
        assertNotNull("the same recording goes on", world.recording)
        world.refusesTurn = true
        camera.reshape()
        runCurrent()
        assertEquals("not under a recording", 0, world.failures)
        world.refusesTurn = false
        world.end(Ending.SIZE)
        runCurrent()
        assertEquals(listOf(Ending.SIZE), world.kept.map { it.second })
        assertEquals(1, world.live.size)
    }

    @Test
    fun `should fall back to the side that worked when the other does not open`() = runTest {
        val camera = camera()
        camera.open(front = false)
        world.refusesTurn = true
        assertTrue(runCatching { camera.turnTo(front = true) }.isFailure)
        assertEquals(1, world.failures)
        assertTrue(world.live.isEmpty())
        camera.open(front = false)
        assertFalse(world.live.single().front)
    }

    @Test
    fun `should ask again only when the user does`() = runTest {
        world.refusesOpen = true
        val camera = camera()
        assertTrue(runCatching { camera.open(front = false) }.isFailure)
        runCurrent()
        assertEquals(1, world.failures)
        world.refusesOpen = false
        camera.open(front = false)
        assertEquals(1, world.live.size)
    }

    /** Anything, in any order, with the steps cut anywhere: afterwards the camera is what was last asked for. */
    @Test
    fun `should end where the last wishes point after any sequence`() = runTest {
        repeat(3_000) { seed ->
            val random = Random(seed)
            val world = World()
            val camera = camera(world)
            var open = false
            var visible = true
            var front = false
            var photos = 0
            fun ask(wish: suspend () -> Unit) = launch(start = CoroutineStart.UNDISPATCHED) { runCatching { wish() } }
            repeat(14) {
                if (random.nextInt(4) == 0 && world.opening?.isActive != true) world.opening = CompletableDeferred()
                if (random.nextInt(4) == 0 && world.taking?.isActive != true) world.taking = CompletableDeferred()
                when (random.nextInt(9)) {
                    0, 1 -> { open = true; front = random.nextBoolean(); val side = front; ask { camera.open(side) } }
                    2 -> { open = false; ask { camera.close() } }
                    3 -> { visible = false; camera.setVisible(false) }
                    4 -> { visible = true; camera.setVisible(true) }
                    5 -> if (open) { front = !front; val side = front; ask { camera.turnTo(side) } }
                    6 -> ask { camera.take(); photos++ }
                    7 -> ask { camera.startRecording(sound = true, maxBytes = 1) }
                    8 -> if (random.nextBoolean()) camera.stopRecording() else world.end(Ending.SIZE, playable = random.nextBoolean())
                }
                if (random.nextBoolean()) runCurrent()
                if (random.nextBoolean()) { world.opening?.complete(Unit); world.taking?.complete(Unit) }
            }
            world.opening?.complete(Unit)
            world.taking?.complete(Unit)
            runCurrent()
            assertEquals("seed $seed captures", if (open && visible) 1 else 0, world.live.size)
            world.live.firstOrNull()?.let { assertEquals("seed $seed side", front, it.front) }
            // Asked for behind the screen, it is not taken from the call yet.
            if (visible || !open) assertEquals("seed $seed call", open, world.lent)
            camera.close()
            runCurrent()
            assertTrue("seed $seed freed", world.live.isEmpty() && !world.lent && world.recording == null)
            assertEquals("seed $seed files", photos + world.kept.count { it.first != null }, world.files)
        }
    }
}
