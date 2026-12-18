package net.mqvi.app.voice

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** Main-thread owner of the system call. The authenticated Mqvi call still owns media.
 * A failed registration falls back to the ordinary room. Once activated, losing
 * the system call must stop that room, even if the page has been suspended. */
internal class DirectCalls(
    private val scope: CoroutineScope,
    private val platform: Platform,
    private val onEnd: (String) -> Unit,
    private val onAudio: (String, Boolean, Boolean) -> Unit,
) {
    data class Call(val id: String, val caller: Boolean, val video: Boolean, val name: String)
    interface Control {
        val routes: AudioRoute.Port
        suspend fun activate(): Boolean
        suspend fun disconnect()
    }

    interface Platform {
        /** Returns when the system call ends, not when it becomes controllable. */
        suspend fun register(call: Call, events: Events)
    }

    interface Events {
        fun ready(control: Control)
        fun disconnected()
        fun audio(held: Boolean, muted: Boolean)
    }

    private var current: Session? = null

    suspend fun connect(call: Call): AudioRoute.Port? {
        val old = current
        if (old != null && old.call.id == call.id) return old.result.await()
        if (old != null) end(old.call.id)
        val session = Session(call)
        current = session
        scope.launch {
            try {
                platform.register(call, session)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Unsupported hardware, an unavailable account or a refused registration.
            } finally {
                session.finished()
            }
        }
        return session.result.await()
    }

    fun end(id: String) {
        val session = current?.takeIf { it.call.id == id } ?: return
        current = null
        session.result.complete(null)
        session.control?.let { disconnect(it) }
    }

    private fun disconnect(control: Control) {
        scope.launch {
            try {
                control.disconnect()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // A remote disconnect can win before the platform receives ours.
            }
        }
    }

    private inner class Session(val call: Call) : Events {
        val result = CompletableDeferred<AudioRoute.Port?>()
        var control: Control? = null
        private var fallback = false

        override fun ready(control: Control) {
            if (current !== this || fallback) return disconnect(control)
            this.control = control
            scope.launch {
                if (current !== this@Session) return@launch
                val ok = try {
                    control.activate()
                } catch (_: Exception) {
                    // Cancellation of the platform operation alone is a failed activation.
                    currentCoroutineContext().ensureActive()
                    false
                }
                if (current !== this@Session) return@launch
                if (ok) {
                    result.complete(control.routes)
                } else {
                    end(call.id)
                    onEnd(call.id)
                }
            }
        }

        fun finished() {
            if (control != null) return disconnected()
            // Never registered. Keep using the original voice SDK for this call.
            fallback = true
            result.complete(null)
        }

        override fun disconnected() {
            if (current !== this || fallback) return
            current = null
            onEnd(call.id)
            result.complete(null)
        }

        override fun audio(held: Boolean, muted: Boolean) {
            if (current === this && !fallback) onAudio(call.id, held, muted)
        }
    }
}
