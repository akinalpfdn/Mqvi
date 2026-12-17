package net.mqvi.app.call

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * A DM call's hang-up the server has not acknowledged yet. The page may be frozen when the call
 * ends natively (the peer said goodbye, the connection died with the screen off), and its hang-up
 * would not reach the server until it wakes: both users would stay "in a call". The call's own
 * key lets this side say it directly (POST /api/calls/{id}/hangup).
 *
 * Kept on disk: the request often goes out exactly when there is no network, and nothing else
 * frees the call until the app runs again. The key is a credential, so the queue is encrypted with
 * a key that never leaves the Android Keystore, as iOS keeps it in the Keychain
 * (CallSupport/PendingCallHangups.swift). Same TTL and retries as iOS.
 */
internal class PendingHangups(
    private val scope: CoroutineScope,
    private val store: Store,
    private val io: CoroutineDispatcher = Dispatchers.IO,
    private val post: (Hangup) -> Int = {
        CallKeyRequest.post(it.serverUrl, it.callId, "hangup", it.key, TIMEOUT_MS)
    },
    private val warn: (String) -> Unit = { Log.w("PendingHangups", it) },
) {
    constructor(context: Context, scope: CoroutineScope) : this(scope, EncryptedStore(context.applicationContext))

    data class Hangup(val callId: String, val key: String, val serverUrl: String, val since: Long)

    interface Store {
        fun read(): List<Hangup>
        fun write(list: List<Hangup>): Boolean
    }

    // VoiceHost owns this queue across page changes. Only this serial IO dispatcher touches
    // the records. Network waits yield it so another call can be recorded immediately.
    private val serial = io.limitedParallelism(1)
    private val pending = mutableListOf<Hangup>()
    private val sending = mutableSetOf<Hangup>()
    private var loaded = false
    private var dirty = false

    // The returned job covers the initial disk attempt only, never the HTTP timeout.
    fun report(hangup: Hangup) = scope.launch(serial) {
        pending.removeAll { it.serverUrl == hangup.serverUrl && it.callId == hangup.callId }
        pending.add(hangup)
        dirty = true
        flush()
        if (hangup in pending) send(hangup, RETRY_DELAYS_MS)
    }

    fun deliverPending() {
        scope.launch(serial) {
            flush()
            pending.toList().forEach { send(it, emptyList()) }
        }
    }

    private fun flush() {
        val now = System.currentTimeMillis()
        if (pending.removeAll { now - it.since >= TTL_MS }) dirty = true
        try {
            // A temporarily locked Keystore is not an empty queue. Merge once we can
            // read it, keeping any newer reports made during the outage.
            if (!loaded) {
                for (saved in store.read()) {
                    if (now - saved.since >= TTL_MS) {
                        dirty = true
                    } else if (pending.none { it.serverUrl == saved.serverUrl && it.callId == saved.callId }) {
                        pending.add(saved)
                    }
                }
                loaded = true
            }
            if (dirty) {
                dirty = !store.write(pending.toList())
                if (dirty) warn("Pending hang-up commit failed")
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            // Keep the in-memory copy for delivery and retry persistence on the next pass.
            warn("Pending hang-up storage unavailable: ${error.javaClass.simpleName}")
        }
    }

    private fun send(hangup: Hangup, retries: List<Long>) {
        if (!sending.add(hangup)) return
        scope.launch(serial) {
            try {
                var attempt = 0
                while (hangup in pending) {
                    if (System.currentTimeMillis() - hangup.since >= TTL_MS) {
                        flush()
                        return@launch
                    }
                    val status = withContext(io) { post(hangup) }
                    // An earlier response must never erase a replacement for the same call.
                    if (hangup !in pending) return@launch
                    if (status in 200..299) {
                        pending.remove(hangup)
                        dirty = true
                        flush()
                        return@launch
                    }
                    warn("Hang-up not accepted (status $status)")
                    flush()
                    val wait = retries.getOrNull(attempt++) ?: return@launch
                    delay(wait)
                }
            } finally {
                sending.remove(hangup)
            }
        }
    }

    private companion object {
        const val TTL_MS = 4 * 60 * 60 * 1000L
        val RETRY_DELAYS_MS = listOf(2_000L, 5_000L)
        const val TIMEOUT_MS = 15_000
    }
}

private class EncryptedStore(private val app: Context) : PendingHangups.Store {
    private val prefs by lazy { app.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }

    override fun read(): List<PendingHangups.Hangup> {
        val stored = prefs.getString(QUEUE, null) ?: return emptyList()
        return try {
            val array = JSONArray(decrypt(stored))
            (0 until array.length()).map {
                val o = array.getJSONObject(it)
                PendingHangups.Hangup(o.getString("callId"), o.getString("key"), o.getString("serverUrl"), o.getLong("since"))
            }
        } catch (_: AEADBadTagException) {
            // Restored ciphertext cannot be opened with a new device's key.
            Log.w(TAG, "Pending hang-up authentication failed")
            emptyList()
        } catch (_: JSONException) {
            Log.w(TAG, "Invalid pending hang-up payload")
            emptyList()
        }
    }

    override fun write(list: List<PendingHangups.Hangup>): Boolean {
        // Await persistence on the IO worker so a failed write can be retried.
        if (list.isEmpty()) return prefs.edit().remove(QUEUE).commit()
        val array = JSONArray()
        for (h in list) {
            array.put(JSONObject().put("callId", h.callId).put("key", h.key).put("serverUrl", h.serverUrl).put("since", h.since))
        }
        return prefs.edit().putString(QUEUE, encrypt(array.toString())).commit()
    }

    private fun secretKey(): SecretKey {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (store.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        return generator.generateKey()
    }

    private fun encrypt(plain: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
        val body = Base64.encodeToString(cipher.doFinal(plain.toByteArray()), Base64.NO_WRAP)
        return "$iv:$body"
    }

    private fun decrypt(stored: String): String {
        val parts = stored.split(":", limit = 2)
        if (parts.size != 2) throw JSONException("Invalid encrypted queue")
        val (iv, body) = try {
            parts.map { Base64.decode(it, Base64.NO_WRAP) }
        } catch (_: IllegalArgumentException) {
            throw JSONException("Invalid queue encoding")
        }
        if (iv.size != 12 || body.size < GCM_TAG_BITS / 8) throw JSONException("Invalid queue size")
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
        return String(cipher.doFinal(body))
    }

    private companion object {
        const val TAG = "PendingHangups"
        const val PREFS = "mqvi_pending_hangups"
        const val QUEUE = "queue"
        const val KEYSTORE = "AndroidKeyStore"
        const val KEY_ALIAS = "mqvi.p2p.pendingHangups"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val GCM_TAG_BITS = 128
    }
}
