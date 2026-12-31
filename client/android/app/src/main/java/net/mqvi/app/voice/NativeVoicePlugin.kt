package net.mqvi.app.voice

import android.Manifest
import android.content.pm.PackageManager
import android.view.ViewGroup
import android.webkit.WebView
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import io.livekit.android.room.track.VideoTrack
import net.mqvi.app.video.NativeVideoSurface
import net.mqvi.app.video.PictureSource
import net.mqvi.app.video.VideoPictureInPicture
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import net.mqvi.app.camera.CameraEffect
import net.mqvi.app.camera.EffectHealth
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
@CapacitorPlugin(name = "NativeVoice", permissions = [
    com.getcapacitor.annotation.Permission(strings = [Manifest.permission.CAMERA], alias = "camera"),
])
internal class NativeVoicePlugin : Plugin(), VoiceEngine.Listener {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var engine: VoiceEngine
    private lateinit var shareSurface: NativeVideoSurface

    private lateinit var host: VoiceHost
    private lateinit var cameraSurface: NativeVideoSurface
    /** The background picker's own picture, seen by nobody else. */
    private lateinit var previewSurface: NativeVideoSurface
    private var answerCover: CallLoadingView? = null
    private var coverTimeout: Job? = null
    private var picture: VideoPictureInPicture? = null

    override fun load() {
        host = VoiceHost.get(context)
        engine = host.engine
        cameraSurface = NativeVideoSurface(bridge.webView)
        cameraSurface.onRenderFailure = { onMediaReport("video.renderer.$it") }
        // NativeVideoSurface reports the frame after applying WebRTC rotation.
        cameraSurface.onVideoSize = { key, width, height ->
            picture?.videoSize(cameraSurface.feed(key), width, height)
            onCameraState(engine.cameras.state)
        }
        previewSurface = NativeVideoSurface(bridge.webView)
        previewSurface.onRenderFailure = { onMediaReport("video.renderer.$it") }
        shareSurface = NativeVideoSurface(bridge.webView)
        shareSurface.onRenderFailure = { onMediaReport("screen_share.renderer.$it") }
        shareSurface.onVideoSize = { key, width, height ->
            picture?.videoSize(shareSurface.feed(key), width, height)
        }
        picture = VideoPictureInPicture.create(activity, ::selectPicture, ::available, ::onMediaReport) { foreground, share ->
            if (host.page === this) engine.setInForeground(foreground, share?.id as? VideoTrack)
        }
        host.attach(this)
    }

    private fun selectPicture(): PictureSource? {
        val state = engine.cameras.state ?: return null
        if (!engine.isConnected || state.reconnecting) return null
        return PictureSource.choose(shareSurface.pictures(true) + cameraSurface.pictures(false),
            state.localId, engine::isWatching)
    }

    private fun available(source: PictureSource): Boolean {
        if (host.page !== this || host.pending || answerCover != null || !engine.hasRoom) return false
        val state = engine.cameras.state ?: return false
        val surface = if (source.share) shareSurface else cameraSurface
        return source.matches(state.localId, surface.feed(source.key), engine.isWatching(source.key))
    }

    /** Cover restored tabs and boot UI until React has committed the adopted call. */
    fun onCallOwner(owner: VoiceHost.Owner?) {
        val previous = answerCover
        if (owner?.fromRing == true) {
            previous?.let(::removeCover)
            val cover = CallLoadingView(context) { host.end(owner.callId) }
            answerCover = cover
            picture?.refresh()
            activity.addContentView(cover, ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            // A failed page load must never leave the app blocked.
            coverTimeout = scope.launch {
                delay(15_000)
                removeCover(cover)
            }
        } else if (previous != null) {
            if (owner == null) return removeCover(previous)
            // The adoption connect runs in a React effect after the room token is rendered.
            bridge.webView.postVisualStateCallback(0L, object : WebView.VisualStateCallback() {
                override fun onComplete(requestId: Long) = removeCover(previous)
            })
        }
    }

    private fun removeCover(cover: CallLoadingView) {
        if (answerCover !== cover) return
        coverTimeout?.cancel()
        coverTimeout = null
        answerCover = null
        cover.dismiss()
        picture?.refresh()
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
        // The page asks for the mic before it joins a channel (devicePermissions.ts); a mic it cannot open must fail here
        // rather than leave it claiming to be live. A call goes on without: the page says that the user is not heard.
        if (call.getString("callId") == null && !isMuted && !hasMicPermission()) {
            call.reject("Microphone permission not granted")
            return
        }
        scope.launch {
            val callId = call.getString("callId")
            val previous = host.owner
            val from = call.getString("adoptFrom")
            val instance = call.getString("instanceId")
            val server = call.getString("serverUrl")
            if (host.pending || host.page !== this@NativeVoicePlugin ||
                (previous != null && (callId != previous.callId || previous.server != server ||
                    previous.instance != (from ?: instance)))) {
                call.reject("Another room owns the microphone", REPLACED_CODE)
                return@launch
            }
            if (from != null) {
                if (previous == null || instance == null || !engine.hasRoom) {
                    call.reject("Call already ended")
                    return@launch
                }
                host.claim(previous.copy(instance = instance, fromRing = false))
                call.resolve(JSObject().put("connected", true))
                return@launch
            }
            val owner = if (callId != null && instance != null && server != null) {
                VoiceHost.Owner(callId, instance, server, call.getBoolean("isCaller") == true,
                    call.getString("endKey") ?: previous?.endKey,
                    call.getDouble("keepAliveMs")?.toLong() ?: previous?.interval,
                    peerName = call.getString("peerName").orEmpty().trim().take(100)
                        .ifBlank { previous?.peerName.orEmpty() },
                    groupId = call.getString("groupId"), rejoinKey = call.getString("rejoinKey") ?: previous?.rejoinKey,
                    redial = CallRecents.target(server, call.getString("accountId"), call.getString("peerId"),
                        call.getBoolean("video") == true))
            } else null
            host.claim(owner)
            try {
                engine.channelSpeech = if (owner == null && server != null) {
                    call.getString("activityKey")?.let { ChannelSpeech(server, it) }
                } else null
                engine.moveKey = moveKey
                if (owner == null) engine.connect(url, token, isMuted, isDeafened, e2eePassphrase)
                else host.connectDirect(owner, url, token, isMuted, isDeafened,
                    call.getBoolean("video") == true, e2eePassphrase)
                call.resolve(JSObject().put("connected", true))
            } catch (e: CancellationException) {
                // A newer connect or a server move is the call now; the page must not end it.
                call.reject("Replaced while connecting", REPLACED_CODE)
            } catch (e: Exception) {
                if (owner != null && host.owner === owner) host.end(owner.callId)
                call.reject("Failed to connect")
            }
        }
    }

    @PluginMethod
    fun disconnect(call: PluginCall) {
        scope.launch {
            val id = call.getString("callId")
            if (!host.pending && host.owner?.fromRing != true && host.page === this@NativeVoicePlugin &&
                id == host.owner?.callId) {
                host.disconnect()
            }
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
        if (enabled && !hasMicPermission() && host.owner == null) {
            call.reject("Microphone permission not granted")
            return
        }
        scope.launch {
            if (!ownsAudio(call)) return@launch call.reject("Audio session replaced", REPLACED_CODE)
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
            if (!ownsAudio(call)) return@launch call.reject("Audio session replaced", REPLACED_CODE)
            engine.setDeafened(deafened)
            call.resolve(JSObject().put("deafened", deafened))
        }
    }

    private fun ownsAudio(call: PluginCall): Boolean =
        host.page === this && call.getString("callId") == host.owner?.callId &&
            (engine.hasRoom || host.owner != null)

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
            picture?.refresh()
            call.resolve()
        }
    }

    /** Expects { clip, shares: { [userId]: rect | null }, holes: rect[], cornerRadius }, rects in CSS px. */
    @PluginMethod
    fun setScreenShareLayout(call: PluginCall) = layout(call, shareSurface)

    @PluginMethod
    fun setCameraLayout(call: PluginCall) = layout(call, cameraSurface)

    private fun layout(call: PluginCall, surface: NativeVideoSurface) {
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
        val holes = (0 until (holesArray?.length() ?: 0)).mapNotNull { i ->
            val hole = holesArray?.optJSONObject(i)
            rect(hole)?.let { NativeVideoSurface.PageHole(it, hole?.optDouble("radius", 0.0)?.toFloat() ?: 0f) }
        }
        scope.launch {
            val state = engine.cameras.state
            if (surface === cameraSurface && state != null && state.front) {
                shares[state.localId]?.let { shares[state.localId] = it.copy(mirrored = true) }
            }
            if (surface === previewSurface && state?.front != false) {
                shares.replaceAll { _, box -> box?.copy(mirrored = true) }
            }
            surface.layout(clip, shares, holes)
            picture?.refresh()
            call.resolve()
        }
    }

    @PluginMethod
    fun setCameraPreviewLayout(call: PluginCall) = layout(call, previewSurface)

    /**
     * Expects { key, kind: "none" | "blur" | "image", landscape?, portrait? } with base64 images.
     * Resolves { needsImages: true } when it does not hold the images of that key yet.
     */
    @PluginMethod
    fun setCameraEffect(call: PluginCall) {
        val key = call.getString("key")
        val kind = call.getString("kind")
        if (key == null || kind == null) return call.reject("Missing camera effect")
        // Already off the main thread.
        when (CameraEffect.get(context).choose(key, kind, call.getString("landscape"), call.getString("portrait"))) {
            CameraEffect.Choice.CHOSEN -> call.resolve(JSObject().put("needsImages", false))
            CameraEffect.Choice.NEEDS_IMAGES -> call.resolve(JSObject().put("needsImages", true))
            CameraEffect.Choice.UNUSABLE -> call.reject("Camera effect unavailable")
        }
    }

    /** The picker can close while the permission question is still on the screen. */
    @Volatile
    private var previewWanted = false

    @PluginMethod
    fun openCameraPreview(call: PluginCall) {
        previewWanted = true
        if (hasCameraPermission()) previewPermissionResult(call)
        else requestPermissionForAlias("camera", call, "previewPermissionResult")
    }

    @com.getcapacitor.annotation.PermissionCallback
    private fun previewPermissionResult(call: PluginCall) {
        if (!hasCameraPermission()) return call.reject("Camera permission denied")
        scope.launch {
            try {
                check(previewWanted)
                engine.cameras.openPreview()
                call.resolve()
            } catch (_: Exception) {
                call.reject("Camera unavailable")
            }
        }
    }

    @PluginMethod
    fun closeCameraPreview(call: PluginCall) {
        previewWanted = false
        scope.launch {
            engine.cameras.closePreview()
            previewSurface.hide()
            call.resolve()
        }
    }

    @PluginMethod
    fun hideScreenShares(call: PluginCall) {
        scope.launch {
            shareSurface.hide()
            picture?.refresh()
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

    override fun onDisconnected(error: String, camera: RoomCameras.State?) {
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
        setFeed(shareSurface, userId, track)
    }

    override fun onCameraVideo(userId: String, track: VideoTrack?) {
        setFeed(cameraSurface, userId, track)
    }

    override fun onPreviewVideo(track: VideoTrack?) {
        setFeed(previewSurface, "preview", track)
    }

    override fun onPreviewFailed() {
        notifyListeners("nativeCameraEffect", JSObject().put("kind", "previewFailed"))
    }

    override fun onCameraEffect(event: EffectHealth.Event) {
        notifyListeners("nativeCameraEffect", when (event) {
            EffectHealth.Event.Failed -> JSObject().put("kind", "failed")
            is EffectHealth.Event.Slow -> JSObject().put("kind", "slow").put("averageMs", event.averageMs)
        })
    }

    private fun setFeed(surface: NativeVideoSurface, userId: String, track: VideoTrack?) {
        surface.setFeed(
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
        picture?.refresh()
    }

    override fun handleOnStart() {
        super.handleOnStart()
        picture?.start()
        if (previewWanted && host.page === this) scope.launch {
            try {
                engine.cameras.openPreview()
            } catch (_: Exception) {
                if (previewWanted) onPreviewFailed()
            }
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        if (host.page === this) {
            host.routes.refresh()
            host.replayMute()
            // It can have been allowed in the settings.
            host.microphoneChanged()
        }
        picture?.resume() ?: engine.setInForeground(true)
        if (host.owner?.fromRing == true) offerCall()
    }

    override fun handleOnPause() {
        super.handleOnPause()
        picture?.pause() ?: engine.setInForeground(false)
    }

    override fun handleOnStop() {
        picture?.stop()
        // Nobody can see it, and Android may take the camera from an app off the screen.
        if (previewWanted && host.page === this) engine.cameras.closePreview()
        super.handleOnStop()
    }

    override fun handleOnDestroy() {
        picture?.destroy()
        picture = null
        answerCover?.let(::removeCover)
        host.detach(this)
        cameraSurface.onVideoSize = null
        shareSurface.onVideoSize = null
        cameraSurface.teardown()
        // The renderer first: it lets go of the track that closing the preview frees.
        previewSurface.teardown()
        engine.cameras.closePreview()
        shareSurface.teardown()
        scope.cancel()
        super.handleOnDestroy()
    }

    private fun direct(kind: String, id: String) {
        notifyListeners("nativeDirectCall", JSObject().put("kind", kind).put("callId", id))
    }

    fun callEnded(id: String) = direct("ended", id)
    fun callMoved(id: String) = direct("moved", id)
    fun onSystemMute(id: String, muted: Boolean) {
        notifyListeners("nativeDirectCall", JSObject().put("kind", "audio").put("callId", id)
            .put("muted", muted))
    }
    fun callDropped(id: String) = direct("dropped", id)
    fun offerCall() {
        host.owner?.let { direct("adopt", it.callId) }
    }

    @PluginMethod
    fun adoptableCall(call: PluginCall) {
        scope.launch {
            host.awaitRingJoin()
            val dm = host.owner
            val state = engine.cameras.state
            if (dm == null || host.startingCamera || !engine.hasRoom || call.getString("server") != dm.server) {
                call.resolve(JSObject())
                return@launch
            }
            call.resolve(JSObject().put("callId", dm.callId).put("instanceId", dm.instance).put("groupId", dm.groupId)
                .put("isCaller", dm.caller).put("state", "connected").put("micEnabled", engine.micEnabled)
                .put("deafened", engine.deafened).put("volume", 100).put("inCallKit", false)
                .put("videoEnabled", state?.isSending == true)
                .put("remoteVideo", state != null && state.cameras.any { it != state.localId })
                .put("facing", if (state?.front == false) "back" else "front"))
        }
    }

    @PluginMethod
    fun discardOrphanedCall(call: PluginCall) {
        scope.launch {
            host.owner?.takeIf { it.callId == call.getString("callId") &&
                it.instance == call.getString("instanceId") }?.let { host.end(it.callId) }
            call.resolve()
        }
    }

    fun onAudioRouteChanged(state: AudioRoute.State) {
        notifyListeners("nativeVoiceAudioRouteChanged", routeJson(state))
    }

    @PluginMethod
    fun getAudioRouteState(call: PluginCall) {
        scope.launch {
            if (host.page !== this@NativeVoicePlugin) return@launch call.reject("Page replaced", "stale")
            host.routes.refresh()
            call.resolve(routeJson(host.routes.state))
        }
    }

    @PluginMethod
    fun selectAudioRoute(call: PluginCall) {
        val id = call.getString("id")
        val generation = call.getInt("generation")
        val revision = call.getInt("revision")
        if (id.isNullOrBlank() || generation == null || revision == null) {
            call.reject("id, generation and revision are required", "unavailable")
            return
        }
        scope.launch {
            if (host.page !== this@NativeVoicePlugin) return@launch call.reject("Page replaced", "stale")
            host.routes.select(id, generation, revision) { error ->
                if (error != null) call.reject("Audio device change failed", error)
                else call.resolve(routeJson(host.routes.state))
            }
        }
    }

    private fun routeJson(state: AudioRoute.State) = JSObject()
        .put("generation", state.generation).put("revision", state.revision)
        .put("status", state.status).put("currentId", state.currentId ?: JSONObject.NULL)
        .put("pendingId", state.pendingId ?: JSONObject.NULL)
        .put("preferred", JSObject().put("kind", state.preferredKind).put("id", state.preferredId ?: JSONObject.NULL))
        .put("devices", JSArray(state.devices.map { device ->
            JSObject().put("id", device.id).put("kind", device.kind).put("selectable", true).apply {
                device.name?.let { put("name", it) }
            }
        }))

    private fun cameraJson(state: RoomCameras.State?) = if (state == null) JSObject() else
        JSObject().put("generation", state.generation).put("allowed", state.allowed)
            .put("localId", state.localId).put("front", state.front)
            .put("cameras", JSArray(state.cameras)).put("muted", JSArray(state.muted))
            .put("ratios", JSONObject(cameraSurface.sizes.mapValues { (_, size) ->
                size.first.toDouble() / size.second
            }))
            .put("reconnecting", state.reconnecting).put("paused", state.paused)

    override fun onMediaReport(event: String) {
        if (host.page === this) notifyListeners("nativeMediaReport", JSObject().put("event", event))
    }

    override fun onCameraState(state: RoomCameras.State?) {
        picture?.refresh()
        notifyListeners("nativeCameraState", cameraJson(state))
    }

    @PluginMethod
    fun getCameraState(call: PluginCall) {
        scope.launch { call.resolve(cameraJson(engine.cameras.state)) }
    }

    @PluginMethod
    fun hideCameras(call: PluginCall) {
        scope.launch {
            cameraSurface.hide()
            picture?.refresh()
            call.resolve()
        }
    }

    @PluginMethod
    fun setHiddenCameras(call: PluginCall) {
        scope.launch {
            try {
                val ids = requireNotNull(call.getArray("userIds")).toList<Any>().filterIsInstance<String>()
                engine.cameras.setHidden(requireNotNull(call.getInt("generation")), ids.toSet())
                call.resolve()
            } catch (_: Exception) {
                call.reject("Room changed")
            }
        }
    }

    @PluginMethod
    fun changeCamera(call: PluginCall) {
        if (call.getBoolean("enabled") == true && !hasCameraPermission()) {
            if (call.getBoolean("automatic") == true && host.isCameraRefused) return call.resolve()
            requestPermissionForAlias("camera", call, "cameraPermissionResult")
        } else cameraPermissionResult(call)
    }

    private fun hasCameraPermission() =
        ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    @com.getcapacitor.annotation.PermissionCallback
    private fun cameraPermissionResult(call: PluginCall) {
        val enabled = call.getBoolean("enabled") == true
        if (enabled && !hasCameraPermission()) {
            call.reject("Camera permission denied")
            return
        }
        scope.launch {
            try {
                engine.cameras.change(requireNotNull(call.getInt("generation")), enabled, call.getBoolean("flip") == true)
                call.resolve()
            } catch (_: Exception) {
                call.reject("Camera unavailable")
            }
        }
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
