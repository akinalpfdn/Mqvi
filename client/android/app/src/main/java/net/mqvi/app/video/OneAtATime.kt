package net.mqvi.app.video

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch

/**
 * Work of which there is one at a time: a phone has few encoders. A later one gives up the one before it. May be asked from
 * any thread; everything, stopping too, is done on that of [scope].
 */
internal class OneAtATime(private val scope: CoroutineScope) {
    private var running: Job? = null

    /** [onStopped] comes also for one that is stopped before it began. */
    fun start(onStopped: () -> Unit, work: suspend () -> Unit) {
        scope.launch {
            val before = running
            val next = scope.launch(start = CoroutineStart.LAZY) {
                before?.cancelAndJoin()
                work()
            }
            running = next
            next.invokeOnCompletion { if (it is CancellationException) onStopped() }
            next.start()
        }
    }

    fun stop() {
        scope.launch { running?.cancel() }
    }
}
