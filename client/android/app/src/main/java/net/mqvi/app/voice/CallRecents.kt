package net.mqvi.app.voice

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
    private data class Tap(val uuid: String, val time: Long)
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

        // Keep the SIP scheme used by Telecom but never give legacy dialers the digits of a call ID.
        fun address(): String {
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

    fun enqueue(id: String, now: Long): Boolean {
        if (id.length != 36) return false
        val uuid = runCatching { UUID.fromString(id).toString() }.getOrNull() ?: return false
        if (!uuid.equals(id, ignoreCase = true)) return false
        if (pending?.let { it.uuid == uuid && now - it.time <= TTL } == true ||
            last?.let { it.uuid == uuid && now - it.time < 2000 } == true) return false
        pending = Tap(uuid, now)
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
            return target(server, account, entry.opt("peer") as? String, entry.opt("video") as? Boolean ?: return null)
        }
        return null
    }
}
