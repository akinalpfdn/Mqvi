package net.mqvi.app.call

import android.Manifest
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import livekit.org.webrtc.PeerConnection
import livekit.org.webrtc.VideoTrack
import net.mqvi.app.video.NativeVideoSurface
import org.json.JSONObject

/**
 * The page's side of P2PCallEngine: the methods and events of iOS's NativeP2PCall plugin
 * (client/src/native/nativeP2PCall.ts), translated and nothing more.
 *
 * Capacitor calls these on its own plugin thread; the engine and the video views are main-thread
 * only, so every call hops to `scope` (main dispatcher) first.
 */
@CapacitorPlugin(
    name = "NativeP2PCall",
    permissions = [
        Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = NativeP2PCallPlugin.MICROPHONE),
        Permission(strings = [Manifest.permission.CAMERA], alias = NativeP2PCallPlugin.CAMERA),
    ],
)
class NativeP2PCallPlugin : Plugin(), P2PCallEngine.Listener {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var engine: P2PCallEngine
    private lateinit var surface: NativeVideoSurface

    /** The start waiting on a permission prompt. */
    private var pendingStart: PendingStart? = null

    private data class PendingStart(
        val gen: Int,
        val isCaller: Boolean,
        val wantsVideo: Boolean,
        val iceServers: List<PeerConnection.IceServer>,
    )

    override fun load() {
        engine = P2PCallEngine(context, this, scope)
        surface = NativeVideoSurface(bridge.webView).apply {
            // Not retained: Capacitor would queue every change; a late subscriber pulls getVideoSizes.
            onVideoSize = { source, width, height ->
                notifyListeners("videoSize", JSObject().put("source", source).put("width", width).put("height", height))
            }
        }
    }

    @PluginMethod
    fun start(call: PluginCall) {
        val callId = call.getString("callId")
        if (callId.isNullOrEmpty()) {
            call.reject("callId is required")
            return
        }
        val owner = P2PCallEngine.Owner(
            callId,
            call.getString("instanceId"),
            call.getString("endKey"),
            call.getString("serverUrl"),
            keepAliveMsOf(call),
        )
        val isCaller = call.getBoolean("isCaller") ?: false
        val wantsVideo = call.getString("callType") == "video"
        val iceServers = iceServers(call.getArray("iceServers"))
        val micEnabled = call.getBoolean("micEnabled")
        val deafened = call.getBoolean("deafened")
        val remoteVolume = call.getDouble("remoteVolume")
        scope.launch {
            val gen = engine.claim(owner)
            // claim starts from a clean call; the page's switches for this one, possibly pressed
            // before start crossed the bridge, come with it.
            micEnabled?.let(engine::setMicEnabled)
            deafened?.let(engine::setDeafened)
            remoteVolume?.let(engine::setRemoteVolume)
            val start = PendingStart(gen, isCaller, wantsVideo, iceServers)
            pendingStart = start
            // Only the capturer needs the camera; audio is not held back by a camera prompt.
            val missing = listOfNotNull(
                MICROPHONE.takeIf { getPermissionState(MICROPHONE) != PermissionState.GRANTED },
                CAMERA.takeIf { wantsVideo && getPermissionState(CAMERA) != PermissionState.GRANTED },
            )
            if (missing.isEmpty()) finishStart(call, start) else requestPermissionForAliases(missing.toTypedArray(), call, "startPermissionResult")
        }
    }

    @PermissionCallback
    private fun startPermissionResult(call: PluginCall) {
        scope.launch {
            val start = pendingStart ?: return@launch call.reject("cancelled")
            finishStart(call, start)
        }
    }

    private fun finishStart(call: PluginCall, start: PendingStart) {
        pendingStart = null
        if (getPermissionState(MICROPHONE) != PermissionState.GRANTED) {
            call.reject("microphone permission denied")
            return
        }
        // The prompt can outlive the call: hung up while it was on screen.
        if (!engine.isCurrent(start.gen)) {
            call.reject("cancelled")
            return
        }
        try {
            val video = engine.start(
                start.gen,
                start.isCaller,
                start.wantsVideo,
                getPermissionState(CAMERA) == PermissionState.GRANTED,
                start.iceServers,
            )
            call.resolve(JSObject().put("video", video))
        } catch (e: Exception) {
            call.reject(e.message ?: "failed to start the call")
        }
    }

    /** applied is false when nothing was set: an offer ignored in glare. */
    @PluginMethod
    fun acceptRemoteOffer(call: PluginCall) {
        val sdp = call.getString("sdp") ?: return call.reject("sdp is required")
        scope.launch {
            engine.acceptRemoteOffer(sdp) { result ->
                result.fold({ call.resolve(JSObject().put("applied", it)) }, { call.reject(it.message) })
            }
        }
    }

    @PluginMethod
    fun acceptRemoteAnswer(call: PluginCall) {
        val sdp = call.getString("sdp") ?: return call.reject("sdp is required")
        scope.launch {
            engine.acceptRemoteAnswer(sdp) { result ->
                result.fold({ call.resolve(JSObject().put("applied", it)) }, { call.reject(it.message) })
            }
        }
    }

    @PluginMethod
    fun addIceCandidate(call: PluginCall) {
        val candidate = call.getString("candidate") ?: return call.reject("candidate is required")
        val sdpMid = call.getString("sdpMid")
        val index = call.getInt("sdpMLineIndex") ?: 0
        scope.launch { engine.addIceCandidate(candidate, sdpMid, index) { call.resolve() } }
    }

    @PluginMethod
    fun setMicEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: true
        scope.launch {
            engine.setMicEnabled(enabled)
            call.resolve()
        }
    }

    @PluginMethod
    fun setRemoteVolume(call: PluginCall) {
        val volume = call.getDouble("volume") ?: 100.0
        scope.launch {
            engine.setRemoteVolume(volume)
            call.resolve()
        }
    }

    @PluginMethod
    fun setDeafened(call: PluginCall) {
        val deafened = call.getBoolean("deafened") ?: false
        scope.launch {
            engine.setDeafened(deafened)
            call.resolve()
        }
    }

    @PluginMethod
    fun setIceServers(call: PluginCall) {
        val servers = iceServers(call.getArray("iceServers"))
        scope.launch {
            engine.setIceServers(servers)
            call.resolve()
        }
    }

    /** Denied: nothing can capture, so the button must not light. Undecided: asks first. */
    @PluginMethod
    fun setVideoEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: true
        scope.launch {
            if (enabled && getPermissionState(CAMERA) != PermissionState.GRANTED) {
                requestPermissionForAlias(CAMERA, call, "videoPermissionResult")
                return@launch
            }
            call.resolve(JSObject().put("enabled", engine.setVideoEnabled(enabled, cameraAllowed = true)))
        }
    }

    @PermissionCallback
    private fun videoPermissionResult(call: PluginCall) {
        scope.launch {
            val allowed = getPermissionState(CAMERA) == PermissionState.GRANTED
            call.resolve(JSObject().put("enabled", engine.setVideoEnabled(true, allowed)))
        }
    }

    @PluginMethod
    fun switchCamera(call: PluginCall) {
        scope.launch {
            engine.switchCamera { facing ->
                call.resolve(JSObject().put("facing", if (facing == CallCamera.Facing.BACK) "back" else "front"))
            }
        }
    }

    /** Where the two feeds belong, in the page's CSS px; the smaller one is the picture-in-picture. */
    @PluginMethod
    fun setVideoLayout(call: PluginCall) {
        val clip = rect(call.getObject("clip"))
        val remote = rect(call.getObject("remote"))
        val local = rect(call.getObject("local"))
        val holesArray = call.getArray("holes")
        val holes = (0 until (holesArray?.length() ?: 0)).mapNotNull { rect(holesArray?.optJSONObject(it)) }
        val radius = (call.getDouble("cornerRadius") ?: 0.0).toFloat()
        val mirror = call.getBoolean("mirrorLocal") ?: true
        // The rounded corners belong to the small box, whichever feed a swap has put in it.
        val remoteIsSmaller = remote != null && local != null && remote.width * remote.height <= local.width * local.height
        val boxes = mapOf(
            REMOTE to remote?.let { NativeVideoSurface.Box(it, if (remoteIsSmaller) radius else 0f) },
            LOCAL to local?.let { NativeVideoSurface.Box(it, if (remoteIsSmaller) 0f else radius, mirrored = mirror) },
        )
        scope.launch {
            surface.layout(clip, boxes, holes)
            call.resolve()
        }
    }

    @PluginMethod
    fun getVideoSizes(call: PluginCall) {
        scope.launch {
            val result = JSObject()
            for ((source, size) in surface.sizes) {
                result.put(source, JSObject().put("width", size.first).put("height", size.second))
            }
            call.resolve(result)
        }
    }

    @PluginMethod
    fun hideVideo(call: PluginCall) {
        scope.launch {
            surface.hide()
            call.resolve()
        }
    }

    @PluginMethod
    fun restartIce(call: PluginCall) {
        scope.launch {
            engine.restartIce()
            call.resolve()
        }
    }

    @PluginMethod
    fun resendPendingOffer(call: PluginCall) {
        scope.launch { call.resolve(JSObject().put("resent", engine.resendPendingOffer())) }
    }

    @PluginMethod
    fun closeCall(call: PluginCall) {
        scope.launch {
            pendingStart = null
            engine.teardown()
            call.resolve()
        }
    }

    /** Which call the native side still runs, so a page waking up can tell whether it ended meanwhile. */
    @PluginMethod
    fun currentCall(call: PluginCall) {
        scope.launch { call.resolve(JSObject().put("callId", engine.currentCallId ?: JSONObject.NULL)) }
    }

    @PluginMethod
    fun adoptableCall(call: PluginCall) {
        scope.launch {
            val adoptable = engine.adoptable() ?: return@launch call.resolve(JSObject().put("callId", JSONObject.NULL))
            call.resolve(JSObject.fromJSONObject(JSONObject(adoptable)))
        }
    }

    @PluginMethod
    fun setOwner(call: PluginCall) {
        val callId = call.getString("callId") ?: return call.reject("callId is required")
        val instanceId = call.getString("instanceId")
        val endKey = call.getString("endKey")
        val keepAliveMs = keepAliveMsOf(call)
        scope.launch {
            if (engine.setOwner(callId, instanceId, endKey, keepAliveMs)) call.resolve() else call.reject("call no longer active")
        }
    }

    /** The server's interval; absent or unusable means no keep-alives. */
    private fun keepAliveMsOf(call: PluginCall): Long? =
        call.getDouble("keepAliveMs")?.toLong()?.takeIf { it > 0 }

    /** Called at page load: a reload keeps this plugin, so a call the old page ran is ended here. */
    @PluginMethod
    fun discardOrphanedCall(call: PluginCall) {
        scope.launch {
            pendingStart = null
            val orphan = engine.discardOrphan() ?: return@launch call.resolve(JSObject().put("discarded", false))
            val result = JSObject().put("discarded", true).put("callId", orphan.callId)
            orphan.instanceId?.let { result.put("instanceId", it) }
            call.resolve(result)
        }
    }

    /** Linear 0–1 levels of what is sent and received, for the speaking rings; null where unknown. */
    @PluginMethod
    fun getAudioLevels(call: PluginCall) {
        scope.launch {
            engine.readAudioLevels { local, remote ->
                call.resolve(JSObject().put("local", local ?: JSONObject.NULL).put("remote", remote ?: JSONObject.NULL))
            }
        }
    }

    // ─── engine events ───

    override fun onLocalDescription(callId: String, type: String, sdp: String) {
        notifyListeners("localDescription", JSObject().put("callId", callId).put("type", type).put("sdp", sdp))
    }

    override fun onIceCandidate(callId: String, candidate: String, sdpMid: String, sdpMLineIndex: Int) {
        notifyListeners(
            "iceCandidate",
            JSObject().put("callId", callId).put("candidate", candidate).put("sdpMid", sdpMid).put("sdpMLineIndex", sdpMLineIndex),
        )
    }

    override fun onConnectionState(callId: String, state: String) {
        notifyListeners("connectionState", JSObject().put("callId", callId).put("state", state))
    }

    override fun onRemoteVideo(callId: String, available: Boolean) {
        notifyListeners("remoteVideo", JSObject().put("callId", callId).put("available", available))
    }

    override fun onLocalVideo(callId: String, available: Boolean) {
        notifyListeners("localVideo", JSObject().put("callId", callId).put("available", available))
    }

    override fun onPeerHungUp(callId: String) {
        notifyListeners("peerHungUp", JSObject().put("callId", callId))
    }

    override fun onRemoteVideoTrack(track: VideoTrack?) = surface.setFeed(REMOTE, track?.let(::feed))

    override fun onLocalVideoTrack(track: VideoTrack?) = surface.setFeed(LOCAL, track?.let(::feed))

    // ─── lifecycle ───

    override fun handleOnResume() {
        super.handleOnResume()
        engine.setInForeground(true)
    }

    override fun handleOnPause() {
        super.handleOnPause()
        engine.setInForeground(false)
    }

    /** The app is going away with the call: nobody is left to hang it up but this side. */
    override fun handleOnDestroy() {
        engine.discardOrphan()
        // Renderers go before the GL context the engine releases next.
        surface.teardown()
        engine.release()
        scope.cancel()
        super.handleOnDestroy()
    }

    // ─── parsing ───

    private fun feed(track: VideoTrack) = NativeVideoSurface.Feed(
        id = track,
        attach = { sink -> track.addSink(sink) },
        detach = { sink -> track.removeSink(sink) },
        prepare = { renderer ->
            renderer.init(engine.eglBase.eglBaseContext, null)
            true
        },
    )

    private fun rect(obj: JSONObject?): NativeVideoSurface.PageRect? {
        if (obj == null) return null
        val rect = NativeVideoSurface.PageRect(
            obj.optDouble("x").toFloat(),
            obj.optDouble("y").toFloat(),
            obj.optDouble("width").toFloat(),
            obj.optDouble("height").toFloat(),
        )
        return rect.takeIf { !it.x.isNaN() && !it.y.isNaN() && !it.width.isNaN() && !it.height.isNaN() }
    }

    private fun iceServers(raw: JSArray?): List<PeerConnection.IceServer> {
        if (raw == null) return emptyList()
        return (0 until raw.length()).mapNotNull { index ->
            val entry = raw.optJSONObject(index) ?: return@mapNotNull null
            val urls = when (val value = entry.opt("urls")) {
                is String -> listOf(value)
                is org.json.JSONArray -> (0 until value.length()).mapNotNull { value.optString(it).takeIf(String::isNotEmpty) }
                else -> return@mapNotNull null
            }
            if (urls.isEmpty()) return@mapNotNull null
            P2PCallEngine.iceServer(urls, entry.optString("username").ifEmpty { null }, entry.optString("credential").ifEmpty { null })
        }
    }

    companion object {
        const val MICROPHONE = "microphone"
        const val CAMERA = "camera"
        private const val REMOTE = "remote"
        private const val LOCAL = "local"
    }
}
