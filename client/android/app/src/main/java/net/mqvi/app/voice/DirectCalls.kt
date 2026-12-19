package net.mqvi.app.voice

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** Main-thread owner of the system call. The authenticated Mqvi call still owns media.
 * A failed registration falls back to the ordinary room. Once activated, losing
 * the system call must stop that room, even if the page has been suspended. */
internal class DirectCalls(
    private val scope: CoroutineScope,
    private val platform: Platform,
    private val onEnd: (id: String, local: Boolean) -> Unit,
    private val onMute: (String, Boolean) -> Unit,
) {
    data class Call(val id: String, val caller: Boolean, val video: Boolean, val name: String,
                    val redial: CallRecents.Target? = null)
    interface Control {
        val routes: AudioRoute.CallPort
        suspend fun activate(): Boolean
        suspend fun disconnect()
    }

    interface Platform {
        /** Returns when the system call ends, not when it becomes controllable. */
        suspend fun register(call: Call, events: Events)
    }

    interface Events {
        fun ready(control: Control): Boolean
        fun answer(): Boolean
        fun disconnected(reject: Boolean = true)
        fun inactive()
        fun mute(muted: Boolean)
    }

    private enum class Phase { RINGING, ANSWERING, JOINING }
    private class Invitation(val answer: () -> Boolean, val decline: () -> Unit)
    private var current: Session? = null

    /** Only an invitation with a device-bound grant can be answered without the page. */
    fun ring(call: Call, remaining: Long, answer: () -> Boolean, decline: () -> Unit) {
        if (call.caller || remaining <= 0) return
        val old = current
        if (old != null) {
            if (old.call.id == call.id || old.phase != Phase.RINGING) return
            end(old.call.id)
        }
        register(Session(call, Invitation(answer, decline))).expireAfter(remaining)
    }

    fun answering(id: String) {
        current?.takeIf { it.call.id == id && it.phase == Phase.RINGING }?.beginAnswer()
    }

    fun cancelRing(id: String, pageOnly: Boolean = false) {
        // A sibling device may win while the page is waiting for socket confirmation.
        // Native answers instead learn the result from their own authorized HTTP request.
        val phase = current?.phase
        if (phase == Phase.RINGING || (pageOnly && phase == Phase.ANSWERING)) end(id)
    }

    fun clearInvitation() {
        current?.takeUnless { it.phase == Phase.JOINING }?.let { end(it.call.id) }
    }

    fun replayMute(id: String) {
        current?.takeIf { it.call.id == id }?.publishMute()
    }

    suspend fun connect(call: Call): AudioRoute.Port? {
        val old = current
        if (old?.call?.id == call.id) {
            old.join()
            return old.result.await()
        }
        if (old != null) end(old.call.id)
        return register(Session(call)).result.await()
    }

    private fun register(session: Session): Session {
        current = session
        scope.launch {
            try {
                if (current === session) platform.register(session.call, session)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Unsupported hardware, an unavailable account or a refused registration.
            } finally {
                session.finished()
            }
        }
        return session
    }

    fun end(id: String) {
        val session = current?.takeIf { it.call.id == id } ?: return
        current = null
        session.clearInvitation()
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

    private inner class Session(val call: Call, private var invitation: Invitation? = null) : Events {
        val result = CompletableDeferred<AudioRoute.Port?>()
        var control: Control? = null
        var phase = if (invitation == null) Phase.JOINING else Phase.RINGING
        private var expiry: Job? = null
        private var muted = false
        private var answeredThroughSystem = false
        private var fallback = false

        fun expireAfter(ms: Long) {
            expiry?.cancel()
            expiry = scope.launch {
                delay(ms)
                if (current === this@Session) {
                    val pending = phase == Phase.ANSWERING
                    end(call.id)
                    if (pending) onEnd(call.id, false)
                }
            }
        }

        fun clearInvitation() {
            invitation = null
            expiry?.cancel()
            expiry = null
        }

        fun beginAnswer() {
            phase = Phase.ANSWERING
            invitation = null
            // A lost page or a service that never starts must not strand a system call.
            expireAfter(30_000L)
        }

        override fun answer(): Boolean {
            if (current !== this || fallback) return false
            if (phase != Phase.RINGING) return true
            val action = invitation ?: return false
            if (!action.answer()) {
                // The ordinary notification can still answer if Android refused the service.
                end(call.id)
                return false
            }
            answeredThroughSystem = true
            beginAnswer()
            return true
        }

        fun join() {
            if (phase == Phase.JOINING) return
            clearInvitation()
            phase = Phase.JOINING
            publishMute()
            control?.let(::activate)
        }

        override fun ready(control: Control): Boolean {
            if (current !== this || fallback) {
                disconnect(control)
                return false
            }
            this.control = control
            if (phase == Phase.JOINING) activate(control)
            return true
        }

        private fun activate(control: Control) {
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
                    control.routes.followSystem = answeredThroughSystem
                    result.complete(control.routes)
                } else {
                    end(call.id)
                    onEnd(call.id, false)
                }
            }
        }

        fun finished() {
            if (control != null) return disconnected(reject = false)
            // Never registered. Keep using the original voice SDK for this call.
            fallback = true
            result.complete(null)
        }

        override fun disconnected(reject: Boolean) {
            if (current !== this || fallback) return
            current = null
            val ring = invitation
            clearInvitation()
            if (phase != Phase.RINGING) onEnd(call.id, reject)
            else if (reject) ring?.decline?.invoke()
            result.complete(null)
        }

        // Some devices can still ask to hold. Release both Telecom and media once.
        override fun inactive() {
            if (current !== this || fallback || phase == Phase.RINGING) return
            end(call.id)
            onEnd(call.id, false)
        }

        override fun mute(muted: Boolean) {
            if (current !== this || fallback) return
            this.muted = muted
            publishMute()
        }

        fun publishMute() {
            if (!fallback && phase == Phase.JOINING) onMute(call.id, muted)
        }
    }
}
