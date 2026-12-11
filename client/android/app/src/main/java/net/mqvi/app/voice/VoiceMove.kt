package net.mqvi.app.voice

import org.json.JSONException
import org.json.JSONObject

/**
 * A move to another voice channel, handed to this user by the server over the old room
 * (server/services/voice_move_handover.go): everything needed to join the target while the page sleeps.
 */
data class VoiceMove(
    val seq: Long,
    val channelId: String,
    /** Empty from a server that names none; the page then keeps the call's own server. */
    val serverId: String,
    val channelName: String,
    val url: String,
    val token: String,
    val e2eePassphrase: String?,
) {
    // The token is a credential: kept out of logs.
    override fun toString(): String = "VoiceMove(seq=$seq, channelId=$channelId)"

    companion object {
        /** server MoveHandoverTopic. */
        const val TOPIC = "mqvi.voice.move"

        private const val VERSION = 1

        /** Null for anything that is not a complete version-1 move. */
        fun parse(data: ByteArray): VoiceMove? {
            val json = try {
                JSONObject(String(data, Charsets.UTF_8))
            } catch (e: JSONException) {
                return null
            }
            if (json.optInt("v") != VERSION) return null
            val seq = json.optLong("seq")
            val channelId = json.optString("channel_id")
            val url = json.optString("url")
            val token = json.optString("token")
            if (seq <= 0 || channelId.isEmpty() || url.isEmpty() || token.isEmpty()) return null
            val passphrase = json.optString("e2ee_passphrase").takeIf { it.isNotEmpty() }
            return VoiceMove(seq, channelId, json.optString("server_id"), json.optString("channel_name"), url, token, passphrase)
        }
    }
}
