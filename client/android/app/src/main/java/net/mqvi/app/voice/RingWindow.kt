package net.mqvi.app.voice

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/** FCM, the foreground page and notification buttons share one notification slot.
 * Serialize the actual post/cancel with its owner. The system notification can
 * outlive the process, so recover its id on the first access. */
internal class RingWindow(restored: String? = null, private var deadline: Long = Long.MAX_VALUE) {
    private val owner = MutableStateFlow(restored)
    val current = owner.asStateFlow()
    private val closed = linkedSetOf<String>()
    private var silent = false

    @Synchronized
    fun post(id: String, silent: Boolean = false, deadline: Long = Long.MAX_VALUE,
             valid: () -> Boolean = { true }, notify: () -> Unit) {
        if (id.isBlank() || id == owner.value || id in closed || !valid()) return
        val previous = owner.value
        owner.value = id
        try {
            notify()
            this.silent = silent
            this.deadline = deadline
        } catch (e: RuntimeException) {
            owner.value = previous
            throw e
        }
        previous?.let(::remember)
    }

    /** Serialize revocation with FCM's last registration check and notification post. */
    @Synchronized
    fun rebind(update: () -> Boolean, cancel: () -> Unit): Boolean {
        if (!update()) return false
        owner.value?.let { close(it, cancel) }
        return true
    }

    @Synchronized
    fun isRinging(now: Long) = owner.value != null && now < deadline

    @Synchronized
    fun take(id: String, now: Long, action: () -> Unit): Boolean {
        if (owner.value != id) return false
        val live = now < deadline
        close(id, action)
        return live
    }

    // The server arbitrates a late decline. A different or consumed slot still cannot be used.
    @Synchronized
    fun decline(id: String, cancel: () -> Unit): Boolean {
        if (owner.value != id) return false
        close(id, cancel)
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
        // Keep in sync with ringingTimeout in server/services/p2p_call_service.go.
        const val TIMEOUT = 35_000L

        // FCM bounds delivery. Never compare its timestamp with the user's wall clock.
        fun deadline(elapsed: Long) = elapsed + TIMEOUT

        // Android rejects a CallStyle without a full-screen intent or a foreground service.
        fun alert(eligible: Boolean, silent: Boolean, post: (Boolean) -> Unit): Boolean {
            fun attempt(callStyle: Boolean) = try {
                post(callStyle)
                true
            } catch (_: IllegalArgumentException) {
                false
            } catch (_: SecurityException) {
                false
            }
            return (eligible && !silent && attempt(true)) || attempt(false)
        }
    }
}
