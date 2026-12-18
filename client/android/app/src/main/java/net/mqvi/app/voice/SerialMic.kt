package net.mqvi.app.voice

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * Brings the room's microphone to what the page wants, one switch at a time.
 *
 * A publish can take the SDK's full 20 s add-track deadline when the server refuses it (measured
 * 2026-12-13), so it runs here, outside the join: a join reports at once and a move can follow. A
 * change made while a switch runs is applied after it, the last one winning. Main thread only.
 */
internal class SerialMic(private val scope: CoroutineScope, private val onError: (Exception) -> Unit) {

    interface Target {
        val mayPublish: Boolean
        val isEnabled: Boolean
        suspend fun setEnabled(enabled: Boolean)
    }

    /** The page's mic switch; kept across rooms. */
    var wanted = false
        private set
    private var blocked = false

    /** A system hold or mute cannot change the user's own mute preference. */
    fun block(value: Boolean) {
        if (blocked == value) return
        blocked = value
        sync()
    }

    private var target: Target? = null
    private var job: Job? = null
    private var dirty = false

    /** The joined room's microphone; what was wanted meanwhile is applied now. */
    fun attach(newTarget: Target) {
        detach()
        target = newTarget
        sync()
    }

    /** The room is going: a switch still running there is abandoned. */
    fun detach() {
        job?.cancel()
        job = null
        target = null
    }

    /** Applied to the attached room; with none (still joining) attach applies it. */
    fun set(enabled: Boolean) {
        wanted = enabled
        sync()
    }

    /** The publish permission changed: a mic the server took away comes back if it is still wanted. */
    fun refresh() = sync()

    /** Waits for the switches asked for so far. */
    suspend fun settled() {
        job?.join()
    }

    private fun sync() {
        val current = target ?: return
        dirty = true
        if (job?.isActive == true) return
        job = scope.launch {
            while (dirty && target === current) {
                dirty = false
                val want = wanted && !blocked
                // Without the permission a publish is refused; ParticipantPermissionsChanged brings it back.
                if (current.isEnabled == want || (want && !current.mayPublish)) continue
                try {
                    current.setEnabled(want)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    onError(e)
                }
            }
        }
    }
}
