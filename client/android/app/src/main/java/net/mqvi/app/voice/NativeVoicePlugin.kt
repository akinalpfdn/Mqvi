package net.mqvi.app.voice

import android.Manifest
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import io.livekit.android.room.track.VideoTrack
import net.mqvi.app.video.NativeVideoSurface
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import net.mqvi.app.voice.dsp.NoiseReduction
import org.json.JSONObject

/** The rejection code of a connect another connect or a move replaced (nativePlugins.ts). */
private const val REPLACED_CODE = "replaced"

/**
 * The page's side of VoiceEngine: the same methods and events as iOS's NativeVoice plugin
 * (client/src/utils/nativePlugins.ts), translated and nothing more.
 *
 * Capacitor calls these on its own plugin thread; the engine and the share views are main-thread
 * only, so every call hops to `scope` (main dispatcher) first.
 */
@CapacitorPlugin(name = "NativeVoice")
class NativeVoicePlugin : Plugin(), VoiceEngine.Listener {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var engine: VoiceEngine
    private lateinit var shareSurface: NativeVideoSurface

    override fun load() {
        engine = VoiceEngine(context, this, scope)
        shareSurface = NativeVideoSurface(bridge.webView)
    }

    @PluginMethod
    fun connect(call: PluginCall) {
        val url = call.getString("url")
        val token = call.getString("token")
        if (url.isNullOrEmpty() || token.isNullOrEmpty()) {
            call.reject("url and token are required")
            return
        }
        val isMuted = call.getBoolean("isMuted") ?: false
        val isDeafened = call.getBoolean("isDeafened") ?: false
        val e2eePassphrase = call.getString("e2eePassphrase")?.takeIf { it.isNotEmpty() }
        val moveKey = call.getString("moveKey")?.takeIf { it.isNotEmpty() }
        // The page asks for the mic before it joins (devicePermissions.ts); a mic it cannot open
        // must fail here rather than leave the call claiming to be live.
        if (!isMuted && !hasMicPermission()) {
            call.reject("Microphone permission not granted")
            return
        }
        scope.launch {
            try {
                engine.moveKey = moveKey
                engine.connect(url, token, isMuted, isDeafened, e2eePassphrase)
                call.resolve(JSObject().put("connected", true))
            } catch (e: CancellationException) {
                // A newer connect or a server move is the call now; the page must not end it.
                call.reject("Replaced while connecting", REPLACED_CODE)
            } catch (e: Exception) {
                call.reject("Failed to connect: ${e.message}")
            }
        }
    }

    @PluginMethod
    fun disconnect(call: PluginCall) {
        scope.launch {
            engine.disconnect()
            call.resolve(JSObject().put("disconnected", true))
        }
    }

    @PluginMethod
    fun setMicEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled")
        if (enabled == null) {
            call.reject("enabled is required")
            return
        }
        if (enabled && !hasMicPermission()) {
            call.reject("Microphone permission not granted")
            return
        }
        scope.launch {
            try {
                engine.setMicEnabled(enabled)
                call.resolve(JSObject().put("micEnabled", enabled))
            } catch (e: Exception) {
                call.reject("Failed to set mic: ${e.message}")
            }
        }
    }

    @PluginMethod
    fun setDeafened(call: PluginCall) {
        val deafened = call.getBoolean("deafened")
        if (deafened == null) {
            call.reject("deafened is required")
            return
        }
        scope.launch {
            engine.setDeafened(deafened)
            call.resolve(JSObject().put("deafened", deafened))
        }
    }

    /** Expects { microphone: { [identity]: gain }, screenShare: { [identity]: gain }, fallback: gain }. */
    @PluginMethod
    fun setRemoteVolumes(call: PluginCall) {
        val microphone = gains(call.getObject("microphone"))
        val screenShare = gains(call.getObject("screenShare"))
        val fallback = call.getDouble("fallback") ?: 1.0
        scope.launch {
            engine.setRemoteVolumes(microphone, screenShare, fallback)
            call.resolve()
        }
    }

    /** Expects { mode: "off" | "standard" | "strong", sensitivity: 0..100, inputVolume: 0..200 }. */
    @PluginMethod
    fun setAudioProcessing(call: PluginCall) {
        val mode = NoiseReduction.fromWire(call.getString("mode"))
        val sensitivity = call.getInt("sensitivity") ?: 100
        val inputVolume = call.getInt("inputVolume") ?: 100
        scope.launch {
            engine.setAudioProcessing(mode, sensitivity, inputVolume)
            call.resolve()
        }
    }

    /** The ping shown in the user bar; { rtt: null } until the connection has one. */
    @PluginMethod
    fun getRtt(call: PluginCall) {
        scope.launch { engine.readRtt { rtt -> call.resolve(JSObject().put("rtt", rtt)) } }
    }

    @PluginMethod
    fun isConnected(call: PluginCall) {
        scope.launch { call.resolve(JSObject().put("connected", engine.isConnected)) }
    }

    /** Expects { userIds: string[] }: the users whose screen shares are watched. */
    @PluginMethod
    fun setWatchedScreenShares(call: PluginCall) {
        val userIds = call.getArray("userIds")?.toList<Any>()?.filterIsInstance<String>()?.toSet()
        if (userIds == null) {
            call.reject("userIds is required")
            return
        }
        scope.launch {
            engine.setWatchedScreenShares(userIds)
            call.resolve()
        }
    }

    /** Expects { clip, shares: { [userId]: rect | null }, holes: rect[], cornerRadius }, rects in CSS px. */
    @PluginMethod
    fun setScreenShareLayout(call: PluginCall) {
        val clip = rect(call.getObject("clip"))
        val sharesObj = call.getObject("shares") ?: JSObject()
        val cornerRadius = (call.getDouble("cornerRadius") ?: 0.0).toFloat()
        val shares = HashMap<String, NativeVideoSurface.Box?>()
        val keys = sharesObj.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            shares[key] = rect(sharesObj.optJSONObject(key))?.let { NativeVideoSurface.Box(it, cornerRadius) }
        }
        val holesArray = call.getArray("holes")
        val holes = (0 until (holesArray?.length() ?: 0)).mapNotNull { rect(holesArray?.optJSONObject(it)) }
        scope.launch {
            shareSurface.layout(clip, shares, holes)
            call.resolve()
        }
    }

    @PluginMethod
    fun hideScreenShares(call: PluginCall) {
        scope.launch {
            shareSurface.hide()
            call.resolve()
        }
    }

    @PluginMethod
    fun getScreenShares(call: PluginCall) {
        scope.launch { call.resolve(JSObject().put("shares", sharesJson(engine.currentScreenShares()))) }
    }

    /** Expects { userId }; resolves { stats } with the share's receiver counters, or null. */
    @PluginMethod
    fun getScreenShareStats(call: PluginCall) {
        val userId = call.getString("userId")
        if (userId.isNullOrEmpty()) {
            call.reject("userId is required")
            return
        }
        scope.launch {
            engine.readScreenShareStats(userId) { stats ->
                call.resolve(JSObject().put("stats", stats?.let { JSONObject(it) } ?: JSONObject.NULL))
            }
        }
    }

    override fun onActiveSpeakers(identities: List<String>) {
        notifyListeners("nativeVoiceActiveSpeakers", JSObject().put("userIds", JSArray(identities)))
    }

    override fun onDisconnected(error: String) {
        notifyListeners("nativeVoiceDisconnected", JSObject().put("error", error))
    }

    override fun onScreenShares(shares: List<VoiceEngine.ScreenShare>) {
        notifyListeners("nativeVoiceScreenShares", JSObject().put("shares", sharesJson(shares)))
    }

    override fun onMoved(move: VoiceMove) {
        notifyListeners(
            "nativeVoiceMoved",
            moveJson(move).put("url", move.url).put("token", move.token).put("e2eePassphrase", move.e2eePassphrase ?: ""),
        )
    }

    override fun onMoveFailed(move: VoiceMove, error: String) {
        notifyListeners("nativeVoiceMoveFailed", moveJson(move).put("error", error))
    }

    private fun moveJson(move: VoiceMove): JSObject = JSObject()
        .put("channelId", move.channelId)
        .put("serverId", move.serverId)
        .put("channelName", move.channelName)
        .put("seq", move.seq)

    override fun onScreenShareVideo(userId: String, track: VideoTrack?) {
        shareSurface.setFeed(
            userId,
            track?.let {
                NativeVideoSurface.Feed(
                    id = it,
                    attach = { sink -> it.addRenderer(sink) },
                    detach = { sink -> it.removeRenderer(sink) },
                    prepare = { renderer -> engine.initRenderer(renderer) },
                )
            },
        )
    }

    override fun handleOnResume() {
        super.handleOnResume()
        engine.setInForeground(true)
    }

    override fun handleOnPause() {
        super.handleOnPause()
        engine.setInForeground(false)
    }

    override fun handleOnDestroy() {
        engine.close()
        shareSurface.teardown()
        scope.cancel()
        super.handleOnDestroy()
    }

    private fun hasMicPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun gains(obj: JSObject?): Map<String, Double> {
        if (obj == null) return emptyMap()
        val out = HashMap<String, Double>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val value = obj.opt(key)
            if (value is Number) out[key] = value.toDouble()
        }
        return out
    }

    private fun rect(obj: JSONObject?): NativeVideoSurface.PageRect? {
        if (obj == null) return null
        return NativeVideoSurface.PageRect(
            obj.optDouble("x").toFloat(),
            obj.optDouble("y").toFloat(),
            obj.optDouble("width").toFloat(),
            obj.optDouble("height").toFloat(),
        ).takeIf { !it.x.isNaN() && !it.y.isNaN() && !it.width.isNaN() && !it.height.isNaN() }
    }

    private fun sharesJson(shares: List<VoiceEngine.ScreenShare>): JSArray = JSArray().apply {
        for (share in shares) {
            put(JSObject().put("userId", share.userId).put("identity", share.identity).put("trackName", share.trackName))
        }
    }
}
