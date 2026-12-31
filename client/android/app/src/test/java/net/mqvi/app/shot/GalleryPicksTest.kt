package net.mqvi.app.shot

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
class GalleryPicksTest {
    private class World(scope: TestScope, private val isStubborn: Boolean = false) : GalleryPicks.Listener<String> {
        val said = mutableListOf<String>()
        val files = mutableSetOf<String>()
        val reads = mutableMapOf<String, CompletableDeferred<Unit>>()
        val picks = GalleryPicks(scope.backgroundScope, ::read, { files -= it }, this)

        private suspend fun read(id: String): String {
            val gate = CompletableDeferred<Unit>()
            reads[id] = gate
            // A stubborn one is whole before it hears that nobody wants it.
            if (isStubborn) withContext(NonCancellable) { gate.await() } else gate.await()
            return "file-$id".also(files::add)
        }

        override fun onPicking(id: String) { said += "picking $id" }
        override fun onPicked(id: String, file: String) { said += "picked $id" }
        override fun onFailed(id: String, cause: Exception) { said += "failed $id" }
        override fun onUnpicked(id: String) { said += "unpicked $id" }
    }

    @Test
    fun `should tell of each mark and bring its file, whichever is first`() = runTest {
        val world = World(this)
        world.picks.pick("a")
        world.picks.pick("b")
        world.picks.pick("a")
        runCurrent()
        world.reads.getValue("b").complete(Unit)
        runCurrent()
        world.reads.getValue("a").complete(Unit)
        runCurrent()
        assertEquals(listOf("picking a", "picking b", "picked b", "picked a"), world.said)
    }

    @Test
    fun `should leave no file of a mark that went while it was on the way`() = runTest {
        for (isStubborn in listOf(false, true)) {
            val world = World(this, isStubborn)
            world.picks.pick("a")
            runCurrent()
            world.picks.unpick("a")
            world.reads.getValue("a").complete(Unit)
            runCurrent()
            assertEquals(listOf("picking a", "unpicked a"), world.said)
            assertEquals(emptySet<String>(), world.files)
        }
    }

    @Test
    fun `should bring a file again that was marked, dropped and marked`() = runTest {
        val world = World(this)
        world.picks.pick("a")
        runCurrent()
        world.picks.drop("a")
        world.picks.pick("a")
        runCurrent()
        world.reads.getValue("a").complete(Unit)
        runCurrent()
        assertEquals(listOf("picking a", "picking a", "picked a"), world.said)
        assertEquals(setOf("file-a"), world.files)
    }

    @Test
    fun `should keep the file of an old mark from passing for the new one`() = runTest {
        val world = World(this, isStubborn = true)
        world.picks.pick("a")
        runCurrent()
        val first = world.reads.getValue("a")
        world.picks.drop("a")
        world.picks.pick("a")
        runCurrent()
        first.complete(Unit)
        runCurrent()
        assertEquals(listOf("picking a", "picking a"), world.said)
        world.reads.getValue("a").complete(Unit)
        runCurrent()
        assertEquals(listOf("picking a", "picking a", "picked a"), world.said)
    }

    @Test
    fun `should say once what could not be read, and take the mark again`() = runTest {
        val world = World(this)
        world.picks.pick("a")
        runCurrent()
        world.reads.getValue("a").completeExceptionally(IOException("no such file"))
        runCurrent()
        world.picks.unpick("a")
        world.picks.pick("a")
        assertEquals(listOf("picking a", "failed a", "picking a"), world.said)
    }

    @Test
    fun `should say nothing after the panel was closed`() = runTest {
        val world = World(this, isStubborn = true)
        world.picks.pick("a")
        runCurrent()
        world.picks.clear()
        world.reads.getValue("a").complete(Unit)
        runCurrent()
        assertEquals(listOf("picking a"), world.said)
        assertEquals(emptySet<String>(), world.files)
    }
}
