package net.mqvi.app.voice

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import io.livekit.android.room.Room
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import net.mqvi.app.call.CallKeyRequest
import net.mqvi.app.MainActivity
import net.mqvi.app.P2PCallPlugin
import net.mqvi.app.VoiceCallService
import net.mqvi.app.call.CallKeepAlive
import net.mqvi.app.call.PendingHangups
import net.mqvi.app.camera.EffectHealth
import java.util.function.Consumer

/** One engine per process. A notification can own it before a WebView exists. Main thread only. */
internal class VoiceHost private constructor(private val app: Context) : VoiceEngine.Listener {
    data class Owner(
        val callId: String, val instance: String, val server: String, val caller: Boolean,
        val endKey: String?, val interval: Long?, val fromRing: Boolean = false, val peerName: String = "",
        val redial: CallRecents.Target? = null,
        val groupId: String? = null, val rejoinKey: String? = null,
    )

    companion object {
        private var singleton: VoiceHost? = null
        fun busy() = singleton?.let { it.ongoingId != null || it.engine.hasRoom } == true
        fun get(context: Context) = singleton ?: VoiceHost(context.applicationContext).also { singleton = it }
        fun onAnswering(id: String) { singleton?.calls?.answering(id) }
        fun onRingCancelled(id: String) {
            val host = singleton ?: return
            host.calls?.cancelRing(id, pageOnly = host.ongoingId != id)
        }

        fun onBindingChanged() {
            val host = singleton ?: return
            host.calls?.clearInvitation()
            (host.systemRing ?: host.answering)?.let { host.end(it.id) }
        }
    }

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var proximity: PowerManager.WakeLock? = null
    private val routePrefs = app.getSharedPreferences("call_audio", Context.MODE_PRIVATE)
    val routes = AudioRoute(scope, routePrefs.getString("route_v1", null),
        save = { routePrefs.edit().putString("route_v1", it).apply() },
        changed = {
            monitorProximity(it.usesEarpiece)
            page?.onAudioRouteChanged(it)
        },
    )

    // The system blanks the display only while near. The route owns this lock across
    // page reloads and releases it on output change or detach, including failed joins.
    @SuppressLint("WakelockTimeout")
    private fun monitorProximity(enabled: Boolean) {
        if (!enabled && proximity == null) return
        try {
            if (!enabled) {
                proximity?.takeIf { it.isHeld }?.release()
                proximity = null
                return
            }
            if (proximity?.isHeld == true) return
            val power = app.getSystemService(PowerManager::class.java) ?: return
            val level = PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK
            if (!power.isWakeLockLevelSupported(level)) return
            proximity = power.newWakeLock(level, "mqvi:earpiece").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (e: RuntimeException) {
            // A missing or restricted proximity service must not interrupt call audio.
            Log.w("MqviVoice", "Proximity change failed: ${e.javaClass.simpleName}")
        }
    }

    val engine = VoiceEngine(app, this, scope, routes)
    private val calls = if (Build.VERSION.SDK_INT >= 26) {
        DirectCalls(scope, AndroidTelecom(app), ::systemEnded) { id, muted ->
            if (owner?.callId == id) {
                engine.setSystemMuted(muted)
                page?.onSystemMute(id, muted)
            }
        }
    } else null
    private val keepAlive = CallKeepAlive(scope, refused = ::onRefused)

    private fun onRefused(target: CallKeepAlive.Target, status: Int) {
        val dm = owner ?: return
        if (dm.callId != target.callId) return
        if (target.room == null) {
            // A late answer about keys the call no longer has here says nothing about the new ones.
            if (dm.endKey == target.key) end(dm.callId, moved = true)
            return
        }
        if (dm.rejoinKey != target.key || target.room != engine.roomName) return
        if (status == 403) return end(dm.callId, moved = true)
        if (recovery != null) return
        val camera = engine.cameras.state
        engine.disconnect()
        recoverRoom(dm, target.key, camera)
    }

    private fun heartbeat(dm: Owner, room: String?) {
        val ms = dm.interval ?: return
        if (room != null && dm.rejoinKey != null) {
            keepAlive.start(CallKeepAlive.Target(dm.callId, dm.rejoinKey, dm.server, room), ms)
        } else if (dm.endKey != null) {
            keepAlive.start(CallKeepAlive.Target(dm.callId, dm.endKey, dm.server), ms)
        }
    }

    fun replayMute() {
        owner?.let { calls?.replayMute(it.callId) }
    }

    private val hangups = PendingHangups(app, scope)
    private val feeds = mutableMapOf<String, VideoTrack>()
    private val shares = mutableMapOf<String, VideoTrack>()
    var page: NativeVoicePlugin? = null
        private set
    var owner: Owner? = null
        private set
    private var answering: RingAction? = null
    private var systemRing: RingAction? = null
    private var systemDeadline = 0L
    private var ringJoin: Job? = null
    private var recovery: Job? = null
    suspend fun awaitRingJoin() { ringJoin?.join(); recovery?.join() }
    val pending get() = answering != null || systemRing != null
    var startingCamera = false
        private set

    /** The call for which the user was asked about the microphone: once for each, wherever it is answered. */
    var micAskedFor: String? = null
        private set

    /** The call for which that question had the camera with it. */
    private var cameraAskedFor: String? = null

    fun noteAsked(callId: String, withCamera: Boolean) {
        micAskedFor = callId
        cameraAskedFor = callId.takeIf { withCamera }
    }

    /** A video call starts with the camera on, but not over a refusal the user gave a moment ago. */
    val isCameraRefused get() = owner != null && owner?.callId == cameraAskedFor

    /** The permission may have come, from the question or the settings: the running call takes the microphone now. */
    fun microphoneChanged() {
        if (!MicAccess.isGranted(app)) return
        engine.microphoneAllowed()
        VoiceCallService.refresh()
    }

    fun ring(ring: RingAction, name: String, video: Boolean, deadline: Long) {
        if (ongoingId != null) return
        calls?.ring(DirectCalls.Call(ring.id, false, video, name, ring.redial), deadline - SystemClock.elapsedRealtime(),
            answer = { startSystemAnswer(ring, deadline) },
            decline = { decline(ring) })
    }

    private fun decline(ring: RingAction) {
        // The receiver claims the notification once and keeps the process alive for HTTP.
        if (P2PCallPlugin.rings(app).current.value == ring.id) {
            app.sendBroadcast(ring.decline(app))
        }
    }

    private fun startSystemAnswer(ring: RingAction, deadline: Long): Boolean {
        if (ongoingId != null || SystemClock.elapsedRealtime() >= deadline ||
            P2PCallPlugin.rings(app).current.value != ring.id) return false
        // Keep the grant in memory and the notification usable until Android has
        // actually allowed the foreground service to use the microphone.
        val command = Intent(app, VoiceCallService::class.java)
            .putExtra(VoiceCallService.SYSTEM_ANSWER, ring.id)
        try {
            ContextCompat.startForegroundService(app, command)
        } catch (_: IllegalStateException) {
            return false
        } catch (_: SecurityException) {
            return false
        }
        systemRing = ring
        systemDeadline = deadline
        return true
    }

    fun answerFromSystem(id: String) {
        val ring = systemRing?.takeIf { it.id == id } ?: return
        if (SystemClock.elapsedRealtime() >= systemDeadline || !P2PCallPlugin.takeNotification(app, id)) {
            trace("stale invitation")
            return end(id)
        }
        systemRing = null
        answer(ring, video = false) { trace(if (it) "system answer approved" else "system answer failed") }
    }

    private fun trace(step: String) {
        if (app.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) Log.d("MqviTelecom", step)
    }

    private fun systemEnded(id: String, local: Boolean) {
        if (ongoingId == id) {
            // Until the service consumes the invitation, the server is still ringing.
            systemRing?.takeIf { it.id == id }?.let {
                if (local) decline(it) else P2PCallPlugin.cancelCallNotification(app, id)
            }
            end(id)
        } else page?.callEnded(id) // Page answer waiting for the socket or room token.
    }

    fun attach(plugin: NativeVoicePlugin) {
        page = plugin
        plugin.onCallOwner(owner)
        hangups.deliverPending()
        for ((id,track) in feeds) plugin.onCameraVideo(id,track)
        for ((id,track) in shares) plugin.onScreenShareVideo(id,track)
    }

    fun detach(plugin: NativeVoicePlugin) {
        if (page !== plugin) return
        page = null
        val dm = owner
        if (dm == null && !pending) engine.disconnect()
        // The notification's join runs in the host and survives a WebView reload
        // while Telecom is registering, before LiveKit has a room.
        if (dm != null && !engine.hasRoom && !dm.fromRing && recovery == null) end(dm.callId)
    }

    fun claim(next: Owner?) {
        owner?.takeIf { it.callId != next?.callId }?.let { calls?.end(it.callId) }
        if (next == null || next.callId != answering?.id) startingCamera = false
        answering = null
        if (owner !== next) {
            recovery?.cancel()
            recovery = null
        }
        owner = next
        page?.onCallOwner(next)
        if (next != null) replayMute()
        val key = next?.endKey
        val ms = next?.interval
        if (next != null && !key.isNullOrBlank() && ms != null && ms >= 1000L) {
            heartbeat(next, if (next.groupId != null) engine.roomName?.takeIf { it.startsWith("dmcall_") } else null)
        } else keepAlive.stop()
        VoiceCallService.refresh()
    }

    /** Both a page join and a notification answer arrive here after server approval.
     * Drop the previous room's audio handler before handing routing to Telecom. */
    suspend fun connectDirect(dm: Owner, url: String, token: String, muted: Boolean, deafened: Boolean,
                              video: Boolean, passphrase: String? = null) {
        if (owner !== dm) throw CancellationException("Call replaced")
        engine.disconnect()
        engine.setMicEnabled(!muted)
        engine.setDeafened(deafened)
        val port = calls?.connect(DirectCalls.Call(dm.callId, dm.caller, video, dm.peerName, dm.redial))
        if (owner !== dm) throw CancellationException("Call replaced while registering")
        engine.connect(url, token, !engine.micEnabled || engine.deafened, engine.deafened, passphrase, port)
        if (owner === dm && dm.groupId != null) heartbeat(dm, engine.roomName)
    }

    private fun report(ended: Owner): Job? {
        val key = ended.endKey ?: return null
        return hangups.report(PendingHangups.Hangup(ended.callId, key, ended.server, System.currentTimeMillis()))
    }

    /** moved: the call goes on, on another device of the user. The page then does not hang it up. */
    @JvmOverloads
    fun end(callId: String, moved: Boolean = false) {
        if (answering?.id == callId || systemRing?.id == callId) {
            calls?.end(callId)
            systemRing = null
            answering = null
            startingCamera = false
            if (engine.hasRoom) VoiceCallService.refresh() else stopService()
            return
        }
        val current = owner?.takeIf { it.callId == callId } ?: return
        val stop = current.endKey?.let { VoiceCallService.captureStop() }
        claim(null)
        engine.disconnect()
        engine.setSystemMuted(false)
        val recording = report(current)
        if (recording == null || stop == null) stopService()
        else scope.launch {
            recording.join()
            stop.run()
        }
        if (moved) page?.callMoved(callId) else page?.callEnded(callId)
    }

    fun disconnect() {
        val dm = owner
        claim(null)
        engine.disconnect()
        engine.setSystemMuted(false)
        if (dm != null) stopService()
    }

    private fun hasCameraPermission() =
        app.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    fun answer(ring: RingAction, video: Boolean, complete: Consumer<Boolean>) {
        if (pending || owner != null) return complete.accept(false)
        calls?.answering(ring.id)
        // A channel stays up until the server approves the switch. Remember a muted
        // channel even if the server removes this participant before the HTTP reply.
        val muted = engine.hasRoom && !engine.micEnabled
        val deafened = engine.hasRoom && engine.deafened
        answering = ring
        // Request the camera service type during the notification tap, before the network wait.
        startingCamera = video && hasCameraPermission()
        if (!VoiceCallService.refresh() && startingCamera) {
            startingCamera = false
            VoiceCallService.refresh()
        }
        var approved = false
        val job = scope.launch {
            val result = ring.respond(app, true)
            if (answering !== ring) {
                result?.let { report(it.owner) }
                return@launch
            }
            if (result == null) {
                end(ring.id)
                return@launch
            }
            val accepted = result.owner
            claim(accepted)
            // Start the page alongside LiveKit. Adoption still waits for the actual room
            // and the final camera state, including an audio-only fallback.
            approved = true
            complete.accept(true)
            try {
                engine.channelSpeech = null
                engine.moveKey = null
                engine.setWatchedScreenShares(emptySet())
                connectDirect(accepted, result.url, result.token, muted || deafened, deafened, video)
                trace("room connected")
                if (owner === accepted && startingCamera) {
                    RoomCameras.startForAnswer(engine.cameras.state, hasCameraPermission()) { generation ->
                        engine.cameras.change(generation, enabled = true, flip = false)
                    }
                    if (owner === accepted) {
                        startingCamera = false
                        VoiceCallService.refresh()
                    }
                }
                if (owner === accepted) page?.offerCall()
            } catch (e: Exception) {
                trace("room failed: ${e.javaClass.simpleName}")
                if (owner === accepted) end(accepted.callId)
            }
        }
        ringJoin = job
        job.invokeOnCompletion {
            if (ringJoin === job) ringJoin = null
            if (!approved) complete.accept(false)
        }
    }

    /** The room this call is in now, null while it has none. */
    fun callRoom(callId: String): Room? = if (owner?.callId == callId) engine.currentRoom else null

    val ongoingId get() = systemRing?.id ?: answering?.id ?: owner?.callId
    val peerName get() = (systemRing?.peerName ?: answering?.peerName ?: owner?.peerName).orEmpty()
        .ifBlank { app.getString(net.mqvi.app.R.string.app_name) }

    private fun stopService() {
        app.stopService(Intent(app, VoiceCallService::class.java))
    }

    override fun onMediaReport(event: String) { page?.onMediaReport(event) }

    override fun onCameraState(state: RoomCameras.State?) {
        page?.onCameraState(state)
        VoiceCallService.refresh()
    }

    override fun onPreviewVideo(track: VideoTrack?) { page?.onPreviewVideo(track) }
    override fun onPreviewFailed() { page?.onPreviewFailed() }
    override fun onCameraEffect(event: EffectHealth.Event) { page?.onCameraEffect(event) }

    override fun onCameraVideo(userId: String, track: VideoTrack?) {
        if (track == null) feeds.remove(userId) else feeds[userId] = track
        page?.onCameraVideo(userId,track)
    }

    override fun onScreenShareVideo(userId: String, track: VideoTrack?) {
        if (track == null) shares.remove(userId) else shares[userId] = track
        page?.onScreenShareVideo(userId,track)
    }

    override fun onDisconnected(error: String, camera: RoomCameras.State?) {
        val dm = owner ?: run { page?.onDisconnected(error); return }
        when (CallDrop.of(error, dm, MainActivity.isAppForeground && page != null && !dm.fromRing)) {
            CallDrop.REJOIN -> dm.rejoinKey?.let { recoverRoom(dm, it, camera) }
            CallDrop.MOVED -> end(dm.callId, moved = true)
            CallDrop.END -> end(dm.callId)
            // Keep the end capability through the page's bounded rejoin. An
            // adopted page never received that secret through the socket.
            CallDrop.PAGE -> page?.callDropped(dm.callId)
        }
    }

    // The web view may be suspended. Only the room changes, Telecom still owns the call.
    private fun recoverRoom(dm: Owner, key: String, camera: RoomCameras.State?) {
        recovery?.cancel()
        heartbeat(dm, null)
        val video = camera?.isSending == true
        startingCamera = video
        VoiceCallService.refresh()
        val action = if (dm.groupId != null) "group-rejoin" else "rejoin"
        val job = scope.launch {
            var moved = false
            for (wait in listOf(100L, 500L, 1500L)) {
                delay(wait)
                if (owner !== dm) return@launch
                var grant: Pair<String, String>? = null
                val status = withContext(Dispatchers.IO) {
                    CallKeyRequest.post(dm.server, dm.callId, action, key, 5000) {
                        if (!it.getBoolean("e2ee_enabled")) grant = it.getString("url") to it.getString("token")
                    }
                }
                if (owner !== dm) return@launch
                moved = status == 403
                if (moved || status == 404) break
                val (url, token) = grant ?: continue
                try {
                    connectDirect(dm, url, token, !engine.micEnabled, engine.deafened, video)
                    if (owner !== dm) return@launch
                    if (video) engine.cameras.restorePosition(camera?.front != false)
                    if (video) RoomCameras.startForAnswer(engine.cameras.state, hasCameraPermission()) { generation ->
                        engine.cameras.change(generation, enabled = true, flip = false)
                    }
                    if (owner === dm) {
                        startingCamera = false
                        VoiceCallService.refresh()
                        if (dm.fromRing) page?.offerCall()
                    }
                    return@launch
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // A second departure may have retired this room during the join.
                }
            }
            if (owner === dm) end(dm.callId, moved)
        }
        recovery = job
        job.invokeOnCompletion { if (recovery === job) recovery = null }
    }

    override fun onActiveSpeakers(identities: List<String>) { page?.onActiveSpeakers(identities) }
    override fun onScreenShares(shares: List<VoiceEngine.ScreenShare>) { page?.onScreenShares(shares) }
    override fun onMoved(move: VoiceMove) { page?.onMoved(move) }
    override fun onMoveFailed(move: VoiceMove, error: String) { page?.onMoveFailed(move,error) }
}
