package net.mqvi.app.call

import android.util.Log
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicInteger

/**
 * Tells the server the call's media still runs (POST /api/calls/{id}/alive). In the background
 * Android freezes the page and its socket dies; the server ends a call one grace window after its
 * socket unless these keep coming, and ignores them while the socket is alive. The interval comes
 * from the server: a quarter of that window.
 *
 * Every attempt runs on its own, so a request stuck in DNS or a slow network never delays the next
 * one, and a failed attempt is retried at once instead of waiting a whole interval: one or two lost
 * requests still leave a live one inside the window.
 */
class CallKeepAlive(
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher = Dispatchers.IO,
    /** Blocking request: the HTTP status, or 0 when it did not get through. */
    private val post: (Target, timeoutMs: Int) -> Int = { target, timeout ->
        CallKeyRequest.post(target.serverUrl, target.callId, "alive", target.key, timeout)
    },
) {

    data class Target(val callId: String, val key: String, val serverUrl: String)

    @Volatile private var ticker: Job? = null
    private var running: Pair<Target, Long>? = null
    private val inFlight = AtomicInteger(0)

    /** Restarts only for a different call, key or interval: the engine calls this on every change. */
    fun start(target: Target, intervalMs: Long) {
        if (running == target to intervalMs && ticker?.isActive == true) return
        stop()
        running = target to intervalMs
        ticker = scope.launch {
            while (isActive) {
                attempt(target, intervalMs, retryOnFailure = true)
                delay(intervalMs)
            }
        }
    }

    fun stop() {
        ticker?.cancel()
        ticker = null
        running = null
    }

    private fun attempt(target: Target, intervalMs: Long, retryOnFailure: Boolean) {
        // Requests that hang (no network) pile up otherwise; two in flight is enough to keep trying.
        if (inFlight.get() >= MAX_IN_FLIGHT) return
        inFlight.incrementAndGet()
        val owner = ticker
        scope.launch(io) {
            val timeout = (intervalMs / 2).coerceIn(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS).toInt()
            val status = try {
                post(target, timeout)
            } finally {
                inFlight.decrementAndGet()
            }
            if (status in 200..299) return@launch
            if (status != 0) Log.w(TAG, "keep-alive not accepted (status $status)")
            if (retryOnFailure && ticker === owner && owner?.isActive == true) {
                delay(RETRY_DELAY_MS)
                if (ticker === owner && owner.isActive) attempt(target, intervalMs, retryOnFailure = false)
            }
        }
    }

    private companion object {
        const val TAG = "CallKeepAlive"
        const val MAX_IN_FLIGHT = 2
        const val RETRY_DELAY_MS = 1_000L
        const val MIN_TIMEOUT_MS = 1_000L
        const val MAX_TIMEOUT_MS = 10_000L
    }
}
