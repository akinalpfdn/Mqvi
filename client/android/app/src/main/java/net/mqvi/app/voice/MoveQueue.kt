package net.mqvi.app.voice

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/**
 * The server's moves, followed one at a time, the newest winning.
 *
 * One worker takes the newest move and follows it; a move that arrives meanwhile cancels only that
 * follow, and the worker goes on to the newer one. The server wants the user in the newer target, and
 * the older join would only delay that past the courier's deadline (measured 2026-12-13: a join stuck on
 * a refused mic publish ignored the next move and the user was removed). A resend of a move already
 * taken is dropped. Main thread only, like VoiceEngine.
 */
internal class MoveQueue(
    private val scope: CoroutineScope,
    /** Joins the move's room. Throws CancellationException when cancelled or replaced meanwhile. */
    private val follow: suspend (VoiceMove) -> Unit,
    private val onMoved: (VoiceMove) -> Unit,
    private val onFailed: (VoiceMove, Exception) -> Unit,
) {
    // The newest move taken. The server numbers moves from its start time, so this only grows.
    private var newestSeq = 0L
    private var pending: VoiceMove? = null
    private var worker: Job? = null
    // The follow in progress; a newer move cancels it.
    private var current: Job? = null

    fun offer(move: VoiceMove) {
        if (move.seq <= newestSeq) return
        newestSeq = move.seq
        pending = move
        current?.cancel()
        if (worker?.isActive != true) worker = scope.launch { drain() }
    }

    /** The page connected or left: that is the call now, and nothing taken is followed any more. */
    fun clear() {
        pending = null
        worker?.cancel()
        worker = null
        current = null
    }

    private suspend fun drain() = coroutineScope {
        while (true) {
            val move = pending ?: break
            pending = null
            val job = launch {
                try {
                    follow(move)
                    onMoved(move)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    // A newer move is the call now; this one's failure says nothing about it.
                    if (pending == null) onFailed(move, e)
                }
            }
            current = job
            // Returns once the follow is done or, cancelled, fully unwound: two joins never overlap.
            job.join()
            if (current === job) current = null
        }
    }
}
