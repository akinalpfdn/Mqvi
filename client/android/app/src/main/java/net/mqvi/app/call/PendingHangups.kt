package net.mqvi.app.call

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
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
class PendingHangups(context: Context, private val scope: CoroutineScope) {

    data class Hangup(val callId: String, val key: String, val serverUrl: String, val since: Long)

    private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val lock = Mutex()

    /** Stores it, then tries to deliver it now and a couple of times after. */
    fun report(hangup: Hangup) {
        scope.launch(Dispatchers.IO) {
            lock.withLock { write(read().filterNot { it.callId == hangup.callId && it.serverUrl == hangup.serverUrl } + hangup) }
            deliver(hangup, retries = RETRY_DELAYS_MS)
        }
    }

    /** Hang-ups no network would take when they happened; the app is up now, so try again. */
    fun deliverPending() {
        scope.launch(Dispatchers.IO) {
            val pending = lock.withLock { read() }
            for (hangup in pending) deliver(hangup, retries = emptyList())
        }
    }

    private suspend fun deliver(hangup: Hangup, retries: List<Long>) {
        var remaining = retries
        while (true) {
            if (System.currentTimeMillis() - hangup.since >= TTL_MS) {
                forget(hangup)
                return
            }
            val status = post(hangup)
            // The server answers a call it no longer has the same way, so 2xx means done.
            if (status in 200..299) {
                forget(hangup)
                return
            }
            Log.w(TAG, "hang-up not accepted (status $status)")
            val wait = remaining.firstOrNull() ?: return // left on disk for the next launch
            remaining = remaining.drop(1)
            delay(wait)
        }
    }

    private suspend fun forget(hangup: Hangup) {
        // An old completion must not remove a replacement record for the same call.
        lock.withLock { write(read().filterNot { it == hangup }) }
    }

    private fun post(hangup: Hangup): Int {
        return try {
            val connection = URL("${hangup.serverUrl}/api/calls/${hangup.callId}/hangup").openConnection() as HttpURLConnection
            try {
                connection.requestMethod = "POST"
                connection.connectTimeout = TIMEOUT_MS
                connection.readTimeout = TIMEOUT_MS
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(JSONObject().put("key", hangup.key).toString().toByteArray()) }
                connection.responseCode
            } finally {
                connection.disconnect()
            }
        } catch (e: Exception) {
            // No URL or key in logs: the key is a credential.
            Log.w(TAG, "hang-up request failed: ${e.javaClass.simpleName}")
            0
        }
    }

    /** Caller holds [lock]. An unreadable queue (key lost with a restore) starts over empty. */
    private fun read(): List<Hangup> {
        val stored = prefs.getString(QUEUE, null) ?: return emptyList()
        return try {
            val array = JSONArray(decrypt(stored))
            (0 until array.length()).map {
                val o = array.getJSONObject(it)
                Hangup(o.getString("callId"), o.getString("key"), o.getString("serverUrl"), o.getLong("since"))
            }.filter { System.currentTimeMillis() - it.since < TTL_MS }
        } catch (e: Exception) {
            Log.w(TAG, "pending hang-ups unreadable, dropped: ${e.javaClass.simpleName}")
            prefs.edit().remove(QUEUE).apply()
            emptyList()
        }
    }

    /** Caller holds [lock]. */
    private fun write(list: List<Hangup>) {
        if (list.isEmpty()) {
            prefs.edit().remove(QUEUE).apply()
            return
        }
        val array = JSONArray()
        for (h in list) {
            array.put(JSONObject().put("callId", h.callId).put("key", h.key).put("serverUrl", h.serverUrl).put("since", h.since))
        }
        prefs.edit().putString(QUEUE, encrypt(array.toString())).apply()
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
        val (iv, body) = stored.split(":", limit = 2)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(GCM_TAG_BITS, Base64.decode(iv, Base64.NO_WRAP)))
        return String(cipher.doFinal(Base64.decode(body, Base64.NO_WRAP)))
    }

    private companion object {
        const val TAG = "PendingHangups"
        const val PREFS = "mqvi_pending_hangups"
        const val QUEUE = "queue"
        const val KEYSTORE = "AndroidKeyStore"
        const val KEY_ALIAS = "mqvi.p2p.pendingHangups"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val GCM_TAG_BITS = 128

        /** Past this the server has given the call up on its own. */
        const val TTL_MS = 4 * 60 * 60 * 1000L
        val RETRY_DELAYS_MS = listOf(2_000L, 5_000L)
        const val TIMEOUT_MS = 15_000
    }
}
