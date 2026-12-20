package net.mqvi.app.voice

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.UUID

/** The push never chooses the host. Only a successful local registration binds the server. */
internal class RingAction private constructor(val id: String, private val registration: String, private val key: String,
                                            val peerName: String, val redial: CallRecents.Target?,
                                            private val ringId: String?, private val groupId: String?) {
    data class Answer(val owner: VoiceHost.Owner, val url: String, val token: String)

    private fun command(context: Context, target: Class<*>) =
        Intent(context, target).apply {
            data = Uri.fromParts("mqvi-call", id, null)
            putExtra("registration",registration)
            putExtra("key",key)
            putExtra("caller", peerName)
            putExtra("ring_id", ringId)
            putExtra("group_id", groupId)
            redial?.let {
                putExtra("caller_id", it.peer)
                putExtra("original_video", it.video)
            }
        }

    fun incoming(context: Context, video: Boolean, deadline: Long): PendingIntent {
        val show = command(context, IncomingCallActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra("video", video)
            .putExtra("deadline", deadline)
        return PendingIntent.getActivity(context, 0, show,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    fun answer(context: Context, video: Boolean) = command(context, AnswerCallActivity::class.java)
        .setAction(if (video) ANSWER_VIDEO else ANSWER)

    fun decline(context: Context) = command(context, VoiceActionReceiver::class.java).setAction(DECLINE)

    fun intent(context: Context, answer: Boolean, video: Boolean = false): PendingIntent {
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        // Android requires the notification tap itself to launch the UI.
        if (answer) {
            val command = answer(context, video).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            return PendingIntent.getActivity(context, 0, command, flags)
        }
        return PendingIntent.getBroadcast(context, 0, decline(context), flags)
    }

    suspend fun respond(context: Context, answer: Boolean): Answer? = withContext(Dispatchers.IO) {
        val server = server(context,registration) ?: return@withContext null
        val operation = if (answer) "answer" else "decline"
        try {
            val request = URL("$server/api/calls/${ringId ?: id}/notification/$operation").openConnection() as HttpURLConnection
            try {
                request.instanceFollowRedirects = false
                request.connectTimeout = 3000
                request.readTimeout = if (answer) 12000 else 4500
                request.requestMethod = "POST"
                request.doOutput = true
                request.setRequestProperty("Content-Type","application/json")
                request.outputStream.use { it.write(JSONObject().put("key",key).toString().toByteArray()) }
                if (request.responseCode != 200 || !answer) return@withContext null
                val body = request.inputStream.bufferedReader().use { JSONObject(it.readText()).getJSONObject("data") }
                val grant = Answer(VoiceHost.Owner(id,body.getString("instance_id"),server,false,
                    body.getString("end_key"),body.getLong("keep_alive_ms"),true, peerName, redial,
                        groupId, body.optString("rejoin_key").takeIf { groupId != null && it.isNotEmpty() }),body.getString("url"),body.getString("token"))
                if ((groupId != null && (body.optString("group_call_id") != id || grant.owner.rejoinKey == null)) ||
                    body.getBoolean("e2ee_enabled") || server(context,registration) != server) {
                    net.mqvi.app.call.CallKeyRequest.post(server,id,"hangup",grant.owner.endKey!!,3000)
                    return@withContext null
                }
                grant
            } finally {
                request.disconnect()
            }
        } catch (_: Exception) { null }
    }

    companion object {
        const val ANSWER = "net.mqvi.app.ANSWER"
        const val ANSWER_VIDEO = "net.mqvi.app.ANSWER_VIDEO"
        const val DECLINE = "net.mqvi.app.DECLINE"
        const val END = "net.mqvi.app.END"
        private const val PREFS = "voice-rings"

        // Keep the original server string for exact owner checks when the page adopts a call.
        fun isValidServer(server: String): Boolean {
            val uri = runCatching { URI(server) }.getOrNull() ?: return false
            return uri.scheme.equals("https", ignoreCase = true) && uri.host != null && uri.rawUserInfo == null &&
                uri.query == null && uri.fragment == null
        }

        // Upgrading a confirmed registration adds its account without invalidating the ring.
        fun sameOwner(binding: Map<String, *>, server: String, id: String, account: String?) =
            binding["server"] == server && binding["id"] == id &&
                (binding["account"] == null || binding["account"] == account)

        /** Re-confirming the same registration on resume must keep a live invitation. */
        fun bind(context: Context, server: String?, id: String?, account: String?): Boolean {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            if (!server.isNullOrBlank() && !id.isNullOrBlank()) {
                require(isValidServer(server))
                val address = server.trimEnd('/')
                val old = prefs.all
                val same = sameOwner(old, address, id, account)
                if (same && old["account"] == account) return false
                prefs.edit().clear().putString("id", id).putString("server", address).putString("account", account).apply()
                return !same
            }
            prefs.edit().clear().apply()
            return true
        }

        fun saveGroups(context: Context, server: String?, account: String?, names: JSONObject?) {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val owner = prefs.all
            if (server == null || account == null || names == null || owner["server"] != server.trimEnd('/') ||
                owner["account"] != account) return
            prefs.edit().putString("groups", names.toString()).apply()
        }

        fun groupName(context: Context, registration: String?, peer: String?): String? {
            val owner = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).all
            if (registration == null || owner["id"] != registration || peer == null) return null
            val names = owner["groups"] as? String ?: return null
            return runCatching { JSONObject(names).optString(peer).take(100).ifBlank { null } }.getOrNull()
        }

        fun isBound(context: Context, registration: String) = server(context, registration) != null

        private fun server(context: Context, id: String): String? {
            val binding = context.getSharedPreferences(PREFS,Context.MODE_PRIVATE).all
            return if (binding["id"] == id) binding["server"] as? String else null
        }

        fun matches(id: String, registration: String, key: String, server: String?): Boolean =
            server != null && registration.isNotBlank() && key.length == 64 &&
                key.all { it in 'a'..'f' || it in '0'..'9' } &&
                runCatching { UUID.fromString(id).toString() }.getOrNull() == id

        fun read(context: Context, id: String?, registration: String?, key: String?, name: String?,
                 peer: String?, video: Boolean, ringId: String? = null, groupId: String? = null): RingAction? {
            if (id == null || registration.isNullOrBlank() || key == null) return null
            val binding = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).all
            val server = binding["server"] as? String
            if (binding["id"] != registration || !matches(id, registration, key, server)) return null
            if ((groupId == null) != (ringId == null) ||
                (ringId != null && !matches(ringId, registration, key, server))) return null
            val redial = CallRecents.target(server, binding["account"] as? String, peer, video)
            return RingAction(id, registration, key, name.orEmpty().trim().take(100), redial, ringId, groupId)
        }

        fun read(context: Context, intent: Intent) = read(context,intent.data?.schemeSpecificPart,
            intent.getStringExtra("registration"),intent.getStringExtra("key"),intent.getStringExtra("caller"),
            intent.getStringExtra("caller_id"), intent.getBooleanExtra("original_video", false),
            intent.getStringExtra("ring_id"), intent.getStringExtra("group_id"))
    }
}
