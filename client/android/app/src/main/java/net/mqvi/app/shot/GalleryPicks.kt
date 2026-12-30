package net.mqvi.app.shot

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * What is marked in the phone's gallery panel, each brought into a file of ours. A mark that is taken away while its file
 * is on the way leaves no file and is not heard of again. One thread only.
 */
internal class GalleryPicks<F>(
    private val scope: CoroutineScope,
    /** Leaves nothing behind when it throws or is cancelled. */
    private val read: suspend (id: String) -> F,
    private val discard: (F) -> Unit,
    private val listener: Listener<F>,
) {
    interface Listener<F> {
        fun onPicking(id: String)
        fun onPicked(id: String, file: F)
        fun onFailed(id: String, cause: Exception)
        fun onUnpicked(id: String)
    }

    private val held = LinkedHashMap<String, Job>()

    fun pick(id: String) {
        if (id in held) return
        listener.onPicking(id)
        val job = scope.launch(start = CoroutineStart.LAZY) {
            // The same picture can be marked again while the file of its first mark is still on the way.
            val self = coroutineContext[Job]
            val file = try {
                read(id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (held[id] === self) {
                    held.remove(id)
                    listener.onFailed(id, e)
                }
                return@launch
            }
            if (held[id] === self) listener.onPicked(id, file) else discard(file)
        }
        held[id] = job
        job.start()
    }

    /** The user took the mark away in the panel. */
    fun unpick(id: String) {
        if (drop(id)) listener.onUnpicked(id)
    }

    /** The page does not want it any more. False when it was not marked. */
    fun drop(id: String): Boolean {
        val job = held.remove(id) ?: return false
        job.cancel()
        return true
    }

    fun clear() {
        held.values.forEach { it.cancel() }
        held.clear()
    }
}
