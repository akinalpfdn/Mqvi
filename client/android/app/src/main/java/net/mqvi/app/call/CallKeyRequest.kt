package net.mqvi.app.call

import android.util.Log
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * A request about one call that the native layer sends on its own (POST /api/calls/{id}/{action}):
 * the page may be frozen and has no socket. The call's end key is the credential.
 */
internal object CallKeyRequest {
    private const val TAG = "CallKeyRequest"

    /** Blocking. The HTTP status, or 0 when the request did not get through. */
    fun post(serverUrl: String, callId: String, action: String, key: String, timeoutMs: Int): Int {
        return try {
            val connection = URL("$serverUrl/api/calls/$callId/$action").openConnection() as HttpURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.requestMethod = "POST"
                connection.connectTimeout = timeoutMs
                connection.readTimeout = timeoutMs
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(JSONObject().put("key", key).toString().toByteArray()) }
                connection.responseCode
            } finally {
                connection.disconnect()
            }
        } catch (e: Exception) {
            // No URL or key in logs: the key is a credential.
            Log.w(TAG, "call $action request failed: ${e.javaClass.simpleName}")
            0
        }
    }
}
