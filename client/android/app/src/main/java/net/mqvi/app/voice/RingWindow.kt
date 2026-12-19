package net.mqvi.app.voice

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/** FCM, the foreground page and notification buttons share one notification slot.
 * Serialize the actual post/cancel with its owner. The system notification can
 * outlive the process, so recover its id on the first access. */
internal class RingWindow(restored: String? = null) {
    private val owner = MutableStateFlow(restored)
    val current = owner.asStateFlow()
    private val closed = linkedSetOf<String>()
    private var silent = false

    @Synchronized
    fun post(id: String, silent: Boolean = false, notify: () -> Unit) {
        if (id.isBlank() || id == owner.value || id in closed) return
        val previous = owner.value
        owner.value = id
        try {
            notify()
            this.silent = silent
        } catch (e: RuntimeException) {
            owner.value = previous
            throw e
        }
        previous?.let(::remember)
    }

    @Synchronized
    fun take(id: String, action: () -> Unit): Boolean {
        if (owner.value != id) return false
        action()
        close(id) {}
        return true
    }

    @Synchronized
    fun silence(id: String, cancel: () -> Unit) {
        // The page now plays the ringtone. A grant arriving later is still valid.
        if (owner.value == id && !silent) {
            cancel()
            silent = true
        }
    }

    @Synchronized
    fun close(id: String, cancel: () -> Unit) {
        if (id.isBlank()) return
        remember(id)
        if (owner.value != id) return
        cancel()
        owner.value = null
    }

    private fun remember(id: String) {
        // A cancel or a WS answer can beat the original push.
        closed.add(id)
        if (closed.size > 64) closed.remove(closed.first())
    }

    companion object {
        const val TIMEOUT = 50_000L

        fun remaining(sentAt: Long, now: Long): Long =
            if (sentAt <= 0) TIMEOUT else TIMEOUT - (now - sentAt).coerceIn(0L, TIMEOUT)
    }
}
