package net.mqvi.app.voice

import android.telecom.CallAttributes
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.UUID

/** Owned by TelecomRedial's serial dispatcher. Only the address book survives process death.
 * The keys are Telecom UUIDs, not Mqvi call IDs, notification grants or phone numbers. */
internal class CallRecents(private val file: File) {
    data class Target(val server: String, val account: String, val peer: String, val video: Boolean)
    private data class Tap(val uuid: String, val time: Long, val requestedVideo: Boolean?)
    private var pending: Tap? = null
    private var last: Tap? = null

    companion object {
        private const val MAX_ENTRIES = 128
        private const val TTL = 30_000L

        fun target(server: String?, account: String?, peer: String?, video: Boolean): Target? {
            if (server == null || server.length > 2048 || !RingAction.isValidServer(server) ||
                account.isNullOrBlank() || account.length > 128 || peer.isNullOrBlank() ||
                peer.length > 128 || account == peer) return null
            return Target(server.trimEnd('/'), account, peer, video)
        }

        fun address(manufacturer: String, sdk: Int, supportsRedial: Boolean): String {
            // One UI on 36.0 logs SIP addresses even without an actionable VoIP callback.
            // Keep the display name on CallAttributes and give Telecom no dialable address.
            if (sdk == 36 && !supportsRedial && manufacturer.equals("samsung", ignoreCase = true)) {
                return "mqvi:Mqvi"
            }
            // Never give legacy dialers the digits of a call ID.
            val alias = UUID.randomUUID().toString().filterNot { it == '-' }
                .map { 'a' + it.digitToInt(16) }.joinToString("")
            return "sip:$alias@mqvi.invalid"
        }
    }

    private fun read(): JSONArray = try {
        if (file.exists()) JSONArray(file.readText()) else JSONArray()
    } catch (_: JSONException) {
        JSONArray()
    }

    fun remember(uuid: String, target: Target) {
        val previous = read()
        val next = JSONArray().put(JSONObject().put("uuid", uuid).put("server", target.server)
            .put("account", target.account).put("peer", target.peer).put("video", target.video))
        for (i in 0 until previous.length()) {
            if (next.length() >= MAX_ENTRIES) break
            val entry = previous.optJSONObject(i) ?: continue
            if (entry.optString("uuid") != uuid) next.put(entry)
        }
        val temp = File(file.parentFile, file.name + ".tmp")
        try {
            temp.writeText(next.toString())
            if (!temp.renameTo(file)) throw IOException("Cannot replace callback history")
        } finally {
            temp.delete()
        }
    }

    fun clear() {
        pending = null
        last = null
        File(file.parentFile, file.name + ".tmp").delete()
        if (file.exists() && !file.delete()) throw IOException("Cannot remove callback history")
    }

    fun enqueue(id: String, now: Long, callType: Int? = null): Boolean {
        if (id.length != 36) return false
        val uuid = runCatching { UUID.fromString(id).toString() }.getOrNull() ?: return false
        if (!uuid.equals(id, ignoreCase = true)) return false
        val requestedVideo = when (callType) {
            null -> null
            CallAttributes.AUDIO_CALL -> false
            CallAttributes.VIDEO_CALL -> true
            else -> {
                if (pending?.uuid == uuid) pending = null
                return false
            }
        }
        if (last?.let { it.uuid == uuid && now - it.time < 2000 } == true) return false
        val waiting = pending
        if (waiting?.uuid == uuid && now - waiting.time <= TTL) {
            // A second choice before login updates the same tap without extending its lifetime.
            if (requestedVideo != null) pending = waiting.copy(requestedVideo = requestedVideo)
            return false
        }
        pending = Tap(uuid, now, requestedVideo)
        return true
    }

    fun take(account: String?, server: String?, now: Long): Target? {
        val tap = pending ?: return null
        pending = null
        last = tap.copy(time = now)
        if (now - tap.time !in 0L..TTL || account == null || server == null) return null
        val entries = read()
        for (i in 0 until entries.length()) {
            val entry = entries.optJSONObject(i) ?: continue
            if (entry.optString("uuid") != tap.uuid) continue
            if (entry.optString("account") != account || entry.optString("server") != server.trimEnd('/')) return null
            val originalVideo = entry.opt("video") as? Boolean ?: return null
            return target(server, account, entry.opt("peer") as? String, tap.requestedVideo ?: originalVideo)
        }
        return null
    }
}
