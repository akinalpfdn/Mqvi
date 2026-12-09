package net.mqvi.app.call

import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Tells the server the call's media still runs (POST /api/calls/{id}/alive). In the background
 * Android freezes the page and its socket dies; the server ends a call one grace window (20 s)
 * after its socket unless these keep coming, and one window after they stop.
 */
class CallKeepAlive(private val scope: CoroutineScope) {

    private var job: Job? = null

    fun start(callId: String, key: String, serverUrl: String) {
        stop()
        job = scope.launch(Dispatchers.IO) {
            while (isActive) {
                val status = CallKeyRequest.post(serverUrl, callId, "alive", key, TIMEOUT_MS)
                if (status != 0 && status !in 200..299) Log.w(TAG, "keep-alive not accepted (status $status)")
                delay(INTERVAL_MS)
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
    }

    private companion object {
        const val TAG = "CallKeepAlive"

        // Interval plus timeout stays inside the server's 20 s grace window.
        const val INTERVAL_MS = 10_000L
        const val TIMEOUT_MS = 5_000
    }
}
