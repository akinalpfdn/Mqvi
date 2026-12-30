package net.mqvi.app.video

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Collections
import java.util.concurrent.Executors
import kotlin.concurrent.thread

/** Media3 ends the app when it is touched from another thread than the one it was made on. */
class OneAtATimeTest {
    private val main = Executors.newSingleThreadExecutor { Thread(it, "main") }
    private val scope = CoroutineScope(SupervisorJob() + main.asCoroutineDispatcher())
    private val work = OneAtATime(scope)
    private val seen = Collections.synchronizedList(mutableListOf<String>())
    private fun here() = Thread.currentThread().name.substringBefore(" @")

    /** Runs until it is stopped, as an export does. */
    private suspend fun export(name: String, begun: CompletableDeferred<Unit>) = suspendCancellableCoroutine<Unit> { done ->
        seen += "$name on ${here()}"
        done.invokeOnCancellation { seen += "$name stopped on ${here()}" }
        begun.complete(Unit)
    }

    /** As Capacitor calls a plugin. */
    private fun fromPlugins(ask: () -> Unit) = thread(name = "CapacitorPlugins", block = ask).join()

    @After
    fun end() {
        main.shutdownNow()
    }

    @Test
    fun `should stop the work on its own thread, whoever asks`() = runBlocking {
        val begun = CompletableDeferred<Unit>()
        val stopped = CompletableDeferred<Unit>()
        fromPlugins { work.start(onStopped = { stopped.complete(Unit) }) { export("a", begun) } }
        withTimeout(5_000) { begun.await() }
        fromPlugins { work.stop() }
        withTimeout(5_000) { stopped.await() }
        assertEquals(listOf("a on main", "a stopped on main"), seen)
    }

    @Test
    fun `should give up the earlier one for a later, and tell of each once`() = runBlocking {
        val begun = List(2) { CompletableDeferred<Unit>() }
        val stopped = List(2) { CompletableDeferred<Unit>() }
        fromPlugins { work.start(onStopped = { stopped[0].complete(Unit) }) { export("a", begun[0]) } }
        withTimeout(5_000) { begun[0].await() }
        fromPlugins { work.start(onStopped = { stopped[1].complete(Unit) }) { export("b", begun[1]) } }
        withTimeout(5_000) { stopped[0].await(); begun[1].await() }
        assertEquals(listOf("a on main", "a stopped on main", "b on main"), seen)
        assertEquals(false, stopped[1].isCompleted)
        fromPlugins { work.stop() }
        withTimeout(5_000) { stopped[1].await() }
    }

    @Test
    fun `should tell of one that is stopped before it began`() = runBlocking {
        val hold = CompletableDeferred<Unit>()
        val stopped = CompletableDeferred<Unit>()
        main.execute { runBlocking { hold.await() } }
        fromPlugins {
            work.start(onStopped = { stopped.complete(Unit) }) { export("a", CompletableDeferred()) }
            work.stop()
        }
        hold.complete(Unit)
        withTimeout(5_000) { stopped.await() }
    }
}
