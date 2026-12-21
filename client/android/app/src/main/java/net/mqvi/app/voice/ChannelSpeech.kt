package net.mqvi.app.voice

import android.os.SystemClock
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.net.URL
import javax.net.ssl.HttpsURLConnection

/** A speech edge may be shorter than the HTTP request. Let that request
 * finish even if the speaker stops. The server checks the current join. */
internal class ChannelSpeech(private val server: String, private val key: String) {
    private var last: Long? = null

    // Called from the engine's main scope.
    fun report(scope: CoroutineScope, user: String) {
        val now = SystemClock.elapsedRealtime()
        if (key.length != 64 || last?.let { now - it < 20_000 } == true) return
        last = now
        scope.launch(Dispatchers.IO) {
            try {
                val origin = URL(server)
                if (origin.protocol != "https" || origin.userInfo != null ||
                    origin.query != null || origin.ref != null) return@launch
                val connection = URL("$server/api/voice/activity").openConnection() as HttpsURLConnection
                try {
                    connection.instanceFollowRedirects = false
                    connection.requestMethod = "POST"
                    connection.connectTimeout = 4_000
                    connection.readTimeout = 4_000
                    connection.doOutput = true
                    connection.setRequestProperty("Content-Type", "application/json")
                    val body = JSONObject().put("key", key).put("user_id", user)
                    connection.outputStream.use { it.write(body.toString().toByteArray()) }
                    connection.responseCode
                } finally {
                    connection.disconnect()
                }
            } catch (_: java.io.IOException) {
                // Best effort. Only new speech can renew activity.
            }
        }
    }
}
