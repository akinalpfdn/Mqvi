package net.mqvi.app.voice

import java.security.GeneralSecurityException
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONException
import org.json.JSONObject

/**
 * A move to another voice channel, handed to this user by the server over the old room
 * (server/services/voice_move_handover.go): everything needed to join the target while the page sleeps.
 * The target's E2EE passphrase comes sealed ([e2eeSealed]): the message passes through the SFU.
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
     * SFU never sees; null when a sealed passphrase does not open (not the room we are in, or tampered).
     */
    fun withPassphraseFrom(oldPassphrase: String?): VoiceMove? {
        val sealed = e2eeSealed ?: return this
        val opened = oldPassphrase?.let { MovePassphrase.open(sealed, it, channelId) } ?: return null
        return copy(e2eePassphrase = opened)
    }

    companion object {
        /** server MoveHandoverTopic. */
        const val TOPIC = "mqvi.voice.move"

        /** server moveHandoverVersion. */
        private const val VERSION = 2

        /** Null for anything that is not a complete move of this version. */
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
            val sealed = json.optString("e2ee_sealed").takeIf { it.isNotEmpty() }
            return VoiceMove(seq, channelId, json.optString("server_id"), json.optString("channel_name"), url, token, sealed)
        }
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

    private fun hexToBytes(hex: String): ByteArray? {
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
}
