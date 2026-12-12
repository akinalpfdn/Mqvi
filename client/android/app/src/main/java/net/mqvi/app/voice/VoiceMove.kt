package net.mqvi.app.voice

import java.security.GeneralSecurityException
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONException
import org.json.JSONObject

/**
 * A move to another voice channel, handed to this user by the server over the old room
 * (server/services/voice_move_handover.go): everything needed to join the target while the page sleeps.
 * It comes in an envelope MACed with this user's move key ([MoveAuth]); the target's E2EE passphrase
 * comes sealed ([e2eeSealed]): the message passes through the SFU.
 */
data class VoiceMove(
    val seq: Long,
    val channelId: String,
    /** Empty from a server that names none; the page then keeps the call's own server. */
    val serverId: String,
    val channelName: String,
    val url: String,
    val token: String,
    val e2eeSealed: String?,
    /** The target's passphrase, once opened with [withPassphraseFrom]. */
    val e2eePassphrase: String? = null,
) {
    // The token and the passphrase are credentials: kept out of logs.
    override fun toString(): String = "VoiceMove(seq=$seq, channelId=$channelId)"

    /**
     * This move with the target's passphrase opened with the old room's, which this engine holds and the
     * SFU never sees. One that does not open is no forgery (the MAC covered the whole move), only keys out
     * of step: the server keeps passphrases in memory, so after a restart the room has a new one while
     * this engine holds the old. The move is followed without it; encrypted shares stay dark until the
     * call is joined again, as when the server had none to seal with.
     */
    fun withPassphraseFrom(oldPassphrase: String?): VoiceMove {
        val sealed = e2eeSealed ?: return this
        return copy(e2eePassphrase = oldPassphrase?.let { MovePassphrase.open(sealed, it, channelId) })
    }

    companion object {
        /** server MoveHandoverTopic. */
        const val TOPIC = "mqvi.voice.move"

        /** server moveHandoverVersion. */
        private const val VERSION = 3

        /**
         * Null for anything that is not a complete move of this version whose MAC verifies under
         * [moveKey] (hex; null when the page gave none: then nothing is followed).
         */
        fun parse(data: ByteArray, moveKey: String?): VoiceMove? {
            val envelope = jsonOf(String(data, Charsets.UTF_8)) ?: return null
            if (envelope.optInt("v") != VERSION) return null
            val body = envelope.optString("move")
            if (moveKey == null || !MoveAuth.verifies(body, envelope.optString("mac"), moveKey)) return null
            val json = jsonOf(body) ?: return null
            val seq = json.optLong("seq")
            val channelId = json.optString("channel_id")
            val url = json.optString("url")
            val token = json.optString("token")
            if (seq <= 0 || channelId.isEmpty() || url.isEmpty() || token.isEmpty()) return null
            val sealed = json.optString("e2ee_sealed").takeIf { it.isNotEmpty() }
            return VoiceMove(seq, channelId, json.optString("server_id"), json.optString("channel_name"), url, token, sealed)
        }

        private fun jsonOf(text: String): JSONObject? = try {
            JSONObject(text)
        } catch (e: JSONException) {
            null
        }
    }
}

/**
 * Verifies what server signMove signs: HMAC-SHA256 of the move's bytes under this user's move key,
 * which only this user is given. A member could send a move too, and the SDK does not always say who
 * sent a packet; it cannot compute another user's key.
 */
internal object MoveAuth {
    fun verifies(move: String, macHex: String, keyHex: String): Boolean {
        val key = hexToBytes(keyHex) ?: return false
        val mac = hexToBytes(macHex) ?: return false
        if (key.isEmpty() || move.isEmpty()) return false
        val hmac = Mac.getInstance("HmacSHA256")
        hmac.init(SecretKeySpec(key, "HmacSHA256"))
        return MessageDigest.isEqual(hmac.doFinal(move.toByteArray(Charsets.UTF_8)), mac)
    }
}

/**
 * Opens what server sealMovePassphrase seals: HKDF-SHA256 (empty salt, info [INFO]) of the old room's
 * passphrase → AES-256-GCM key; hex of nonce ‖ ciphertext ‖ tag; the target channel id authenticated.
 */
internal object MovePassphrase {
    private const val INFO = "mqvi.voice.move.v2"
    private const val NONCE_BYTES = 12
    private const val TAG_BYTES = 16

    fun open(sealedHex: String, oldPassphrase: String, channelId: String): String? {
        val sealed = hexToBytes(sealedHex) ?: return null
        if (sealed.size < NONCE_BYTES + TAG_BYTES) return null
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(
                Cipher.DECRYPT_MODE,
                SecretKeySpec(hkdfSha256(oldPassphrase.toByteArray(Charsets.UTF_8)), "AES"),
                GCMParameterSpec(TAG_BYTES * 8, sealed, 0, NONCE_BYTES),
            )
            cipher.updateAAD(channelId.toByteArray(Charsets.UTF_8))
            String(cipher.doFinal(sealed, NONCE_BYTES, sealed.size - NONCE_BYTES), Charsets.UTF_8)
        } catch (e: GeneralSecurityException) {
            null
        }
    }

    /** RFC 5869 with an empty salt (a zero key of the hash's length) and one 32-byte block. */
    private fun hkdfSha256(ikm: ByteArray): ByteArray {
        val extract = Mac.getInstance("HmacSHA256")
        extract.init(SecretKeySpec(ByteArray(32), "HmacSHA256"))
        val prk = extract.doFinal(ikm)
        val expand = Mac.getInstance("HmacSHA256")
        expand.init(SecretKeySpec(prk, "HmacSHA256"))
        expand.update(INFO.toByteArray(Charsets.UTF_8))
        expand.update(1)
        return expand.doFinal()
    }

}

internal fun hexToBytes(hex: String): ByteArray? {
    if (hex.length % 2 != 0) return null
    val out = ByteArray(hex.length / 2)
    for (i in out.indices) {
        val high = Character.digit(hex[i * 2], 16)
        val low = Character.digit(hex[i * 2 + 1], 16)
        if (high < 0 || low < 0) return null
        out[i] = ((high shl 4) or low).toByte()
    }
    return out
}
