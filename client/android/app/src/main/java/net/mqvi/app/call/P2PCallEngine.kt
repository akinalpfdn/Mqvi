package net.mqvi.app.call

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import io.livekit.android.LiveKit
import io.livekit.android.audio.AudioSwitchHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import livekit.org.webrtc.AddIceObserver
import livekit.org.webrtc.AudioSource
import livekit.org.webrtc.AudioTrack
import livekit.org.webrtc.DataChannel
import livekit.org.webrtc.DefaultVideoDecoderFactory
import livekit.org.webrtc.DefaultVideoEncoderFactory
import livekit.org.webrtc.EglBase
import livekit.org.webrtc.IceCandidate
import livekit.org.webrtc.MediaConstraints
import livekit.org.webrtc.MediaStream
import livekit.org.webrtc.PeerConnection
import livekit.org.webrtc.PeerConnectionFactory
import livekit.org.webrtc.RtpReceiver
import livekit.org.webrtc.SdpObserver
import livekit.org.webrtc.SessionDescription
import livekit.org.webrtc.VideoSource
import livekit.org.webrtc.VideoTrack
import livekit.org.webrtc.audio.JavaAudioDeviceModule
import java.nio.ByteBuffer

/**
 * Native media for a DM call on Android; the page keeps the call state and the signalling, as with
 * iOS's NativeP2PCallPlugin.swift, which this mirrors.
 *
 * In the WebView the call stopped with the screen off: with no audio flowing, the WebView froze the
 * page about a minute after it was hidden (measured for channel voice, 2026-12-07). Here the
 * connection lives in the app process, kept alive by VoiceCallService, and the parts the frozen
 * page cannot do are done natively: the peer's goodbye ends the call, a connection that stays dead
 * in the background ends it, and the hang-up reaches the server with the call's own key.
 *
 * No Capacitor types (NativeP2PCallPlugin adapts it), so another app framework can drive it. Main
 * thread only; WebRTC's callbacks are handed back to `scope` (main dispatcher) first.
 */
class P2PCallEngine(
    context: Context,
    private val listener: Listener,
    private val scope: CoroutineScope,
) {

    interface Listener {
        fun onLocalDescription(callId: String, type: String, sdp: String)
        fun onIceCandidate(callId: String, candidate: String, sdpMid: String, sdpMLineIndex: Int)
        fun onConnectionState(callId: String, state: String)
        fun onRemoteVideo(callId: String, available: Boolean)
        /** Our camera stopped (it failed to start); the call no longer has a picture of ours. */
        fun onLocalVideo(callId: String, available: Boolean)
        fun onPeerHungUp(callId: String)
        /** The peer's picture to draw, or null. Let go of renderers on null: the call is closing. */
        fun onRemoteVideoTrack(track: VideoTrack?)
        /** Our own picture for the self-view, or null. */
        fun onLocalVideoTrack(track: VideoTrack?)
    }

    /**
     * The page running the call, and what this side needs to hang up without it. [keepAliveMs]
     * comes from the server with the key; null means no keep-alives (no /alive there).
     */
    data class Owner(
        val callId: String,
        val instanceId: String?,
        val endKey: String?,
        val serverUrl: String?,
        val keepAliveMs: Long? = null,
    )

    /** A connection's state, as the page names them (RTCPeerConnectionState). */
    private fun nameOf(state: PeerConnection.PeerConnectionState): String = state.name.lowercase()

    private val appContext = context.applicationContext
    private val hangups = PendingHangups(appContext, scope)
    private val keepAlive = CallKeepAlive(scope)
    private val mainHandler = Handler(Looper.getMainLooper())

    /** The GL context the call's frames are drawn with. */
    private val eglLazy = lazy { EglBase.create() }
    val eglBase: EglBase by eglLazy
    private val factoryLazy = lazy { createFactory() }
    private val factory: PeerConnectionFactory by factoryLazy
    /** The factory's audio module; the factory does not release it. */
    private var audioDevice: JavaAudioDeviceModule? = null

    private var owner: Owner? = null
    private var pc: PeerConnection? = null
    private var rtcConfig: PeerConnection.RTCConfiguration? = null
    private var audioSource: AudioSource? = null
    private var audioTrack: AudioTrack? = null
    private var videoSource: VideoSource? = null
    private var videoTrack: VideoTrack? = null
    private var camera: CallCamera? = null
    private var remoteAudio: AudioTrack? = null
    private var remoteVideo: VideoTrack? = null
    private var control: DataChannel? = null
    private var audioRouting: AudioSwitchHandler? = null
    private var deadCallCheck: Job? = null

    private var isCaller = false
    /** Renegotiation is the offerer's job; the answerer only ever answers. */
    private var makingOffer = false
    /** Holds onRenegotiationNeeded back until start sends the single initial offer. */
    private var negotiationArmed = false
    /** Kept apart from the track: a mute can arrive before the track exists. */
    private var micEnabled = true
    private var remoteGain = 1.0
    /** Deafened silences the peer without touching remoteGain, the setting undeafen returns to. */
    private var remoteDeafened = false
    private var isInForeground = true
    /** Bumped by claim and teardown; work finishing after a permission prompt checks it first. */
    private var generation = 0

    private val effectiveRemoteGain: Double
        get() = if (remoteDeafened) 0.0 else remoteGain

    val currentCallId: String?
        get() = owner?.callId

    init {
        hangups.deliverPending()
    }

    /**
     * The page asked to start a call. Owned from here, while permissions are asked, so a reload in
     * the meantime hangs it up in this page's name. Returns the generation [start] must match.
     */
    fun claim(next: Owner): Int {
        teardown()
        owner = next
        return generation
    }

    /** The prompt outlived the call: hung up (or replaced) while it was on screen. */
    fun isCurrent(gen: Int): Boolean = gen == generation

    /** Builds the connection; resolves whether a camera is published. Throws when it cannot. */
    fun start(gen: Int, isCaller: Boolean, wantsVideo: Boolean, cameraAllowed: Boolean, iceServers: List<PeerConnection.IceServer>): Boolean {
        val callId = owner?.callId
        check(gen == generation && callId != null) { "cancelled" }

        // Bluetooth > wired > speaker > earpiece, as channel voice (LiveKit's AudioSwitch default).
        audioRouting = AudioSwitchHandler(appContext).also { it.start() }

        val config = PeerConnection.RTCConfiguration(iceServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            // Trickle ICE: candidates go out as they are gathered, the way the web engine does it.
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        }
        val observer = Observer()
        val connection = factory.createPeerConnection(config, observer) ?: run {
            teardown()
            error("failed to create peer connection")
        }
        observer.connection = connection
        pc = connection
        rtcConfig = config
        this.isCaller = isCaller
        makingOffer = false
        negotiationArmed = false

        val source = factory.createAudioSource(audioConstraints())
        val track = factory.createAudioTrack("mqvi-audio", source)
        track.setEnabled(micEnabled)
        connection.addTrack(track, listOf(STREAM_ID))
        audioSource = source
        audioTrack = track

        // Pre-agreed id on both sides, so it needs no announcing; an older peer never opens it.
        control = connection.createDataChannel(CONTROL_LABEL, DataChannel.Init().apply {
            negotiated = true
            id = 0
        })?.also { it.registerObserver(ControlObserver(it)) }

        // A call that never connects (its offer never came) changes no state to watch for.
        scheduleDeadCallCheck(connection, callId, FIRST_CONNECT_DELAY_MS)

        // Video calls publish the camera from the start, so a toggle never renegotiates.
        val video = wantsVideo && cameraAllowed
        if (wantsVideo && !video) Log.i(TAG, "camera permission denied; continuing with audio only")
        if (video) {
            addVideoTrack(connection)
            startCamera()
        }
        if (isCaller) {
            negotiationArmed = true
            createOffer(connection)
        }
        applyKeepAlive()
        return video
    }

    /** Both sides offered at once: the caller's offer wins. [done] gets whether it was applied. */
    fun acceptRemoteOffer(sdp: String, done: (Result<Boolean>) -> Unit) {
        val connection = pc ?: return done(Result.failure(IllegalStateException("no active call")))
        if (isCaller && (makingOffer || connection.signalingState() != PeerConnection.SignalingState.STABLE)) {
            return done(Result.success(false))
        }
        connection.setRemoteDescription(object : SdpCallback() {
            override fun onSetSuccess() = onMain {
                if (connection !== pc) return@onMain done(Result.success(false))
                connection.createAnswer(object : SdpCallback() {
                    override fun onCreateSuccess(answer: SessionDescription) = onMain {
                        if (connection !== pc) return@onMain done(Result.success(false))
                        connection.setLocalDescription(object : SdpCallback() {
                            override fun onSetSuccess() = onMain {
                                emitLocalDescription(connection, "answer", answer.description)
                                done(Result.success(true))
                            }

                            override fun onSetFailure(error: String?) = onMain {
                                done(Result.failure(IllegalStateException("setLocalDescription(answer) failed: $error")))
                            }
                        }, answer)
                    }

                    override fun onCreateFailure(error: String?) = onMain {
                        done(Result.failure(IllegalStateException("createAnswer failed: $error")))
                    }
                }, MediaConstraints())
            }

            override fun onSetFailure(error: String?) = onMain {
                done(Result.failure(IllegalStateException("setRemoteDescription(offer) failed: $error")))
            }
        }, SessionDescription(SessionDescription.Type.OFFER, sdp))
    }

    /** A late answer against a stable state is survivable; [done] gets false and the call runs on. */
    fun acceptRemoteAnswer(sdp: String, done: (Result<Boolean>) -> Unit) {
        val connection = pc ?: return done(Result.failure(IllegalStateException("no active call")))
        connection.setRemoteDescription(object : SdpCallback() {
            override fun onSetSuccess() = onMain { done(Result.success(true)) }
            override fun onSetFailure(error: String?) = onMain {
                Log.w(TAG, "setRemoteDescription(answer): $error")
                done(Result.success(false))
            }
        }, SessionDescription(SessionDescription.Type.ANSWER, sdp))
    }

    fun addIceCandidate(sdp: String, sdpMid: String?, sdpMLineIndex: Int, done: () -> Unit) {
        // The call is gone: the candidate is meaningless.
        val connection = pc ?: return done()
        connection.addIceCandidate(IceCandidate(sdpMid, sdpMLineIndex, sdp), object : AddIceObserver {
            override fun onAddSuccess() = onMain(done)
            override fun onAddFailure(error: String?) = onMain {
                Log.w(TAG, "addIceCandidate: $error")
                done()
            }
        })
    }

    fun setMicEnabled(enabled: Boolean) {
        micEnabled = enabled
        audioTrack?.setEnabled(enabled)
    }

    /** 0–200%, as on the web; the track takes a gain where 1 is unchanged. */
    fun setRemoteVolume(percent: Double) {
        remoteGain = percent.coerceIn(0.0, 200.0) / 100
        remoteAudio?.setVolume(effectiveRemoteGain)
    }

    /** Silences the peer while deafened; undeafen plays at the volume set before. */
    fun setDeafened(deafened: Boolean) {
        remoteDeafened = deafened
        remoteAudio?.setVolume(effectiveRemoteGain)
    }

    /** Fresh TURN credentials for a relayed reconnect. */
    fun setIceServers(iceServers: List<PeerConnection.IceServer>) {
        val connection = pc ?: return
        val config = rtcConfig ?: return
        config.iceServers = iceServers
        if (!connection.setConfiguration(config)) Log.w(TAG, "setConfiguration during recovery failed")
    }

    /** Returns the camera state actually reached. */
    fun setVideoEnabled(enabled: Boolean, cameraAllowed: Boolean): Boolean {
        val track = videoTrack ?: return false
        val on = enabled && cameraAllowed
        track.setEnabled(on)
        if (on && camera == null) startCamera() else camera?.setEnabled(on)
        listener.onLocalVideoTrack(if (on) track else null)
        return on
    }

    fun switchCamera(done: (CallCamera.Facing) -> Unit) {
        val current = camera ?: return done(CallCamera.Facing.FRONT)
        current.flip(done)
    }

    /** Only the offerer can restart; the answerer asks the peer to, in the page. */
    fun restartIce() {
        val connection = pc ?: return
        if (!isCaller) return
        // An unanswered offer blocks a restart until the answer comes; it may have been lost on
        // the way, so send it again instead.
        if (!resendPendingOffer()) connection.restartIce()
    }

    fun resendPendingOffer(): Boolean {
        val connection = pc ?: return false
        val offer = connection.localDescription ?: return false
        if (connection.signalingState() != PeerConnection.SignalingState.HAVE_LOCAL_OFFER || makingOffer) return false
        emitLocalDescription(connection, "offer", offer.description)
        return true
    }

    /** The page that now runs the call, and its key when it arrived after the start. */
    fun setOwner(callId: String, instanceId: String?, endKey: String?, keepAliveMs: Long?): Boolean {
        val current = owner ?: return false
        if (current.callId != callId) return false
        owner = current.copy(
            instanceId = instanceId ?: current.instanceId,
            endKey = endKey ?: current.endKey,
            keepAliveMs = keepAliveMs ?: current.keepAliveMs,
        )
        applyKeepAlive()
        return true
    }

    /**
     * A call a previous page left running with its media still alive, for the new page to take
     * over instead of hanging up (the page was reloaded, not the call). Null when there is none.
     */
    fun adoptable(): Map<String, Any>? {
        val current = owner ?: return null
        val connection = pc ?: return null
        val state = connection.connectionState()
        if (state == PeerConnection.PeerConnectionState.FAILED || state == PeerConnection.PeerConnectionState.CLOSED) return null
        val result = mutableMapOf<String, Any>(
            "callId" to current.callId,
            "isCaller" to isCaller,
            "state" to nameOf(state),
            "micEnabled" to micEnabled,
            "videoEnabled" to (videoTrack?.enabled() ?: false),
            "facing" to if (camera?.facing == CallCamera.Facing.BACK) "back" else "front",
            "remoteVideo" to (remoteVideo != null),
            "volume" to remoteGain * 100,
            "deafened" to remoteDeafened,
            // Android has no system call screen to take down.
            "inCallKit" to false,
        )
        current.instanceId?.let { result["instanceId"] = it }
        return result
    }

    /** Called at page load: a reload keeps this engine, so a call the old page ran is ended here. */
    fun discardOrphan(): Owner? {
        val orphan = owner
        // Unconditionally: this also cancels a start still behind a permission prompt.
        teardown()
        orphan?.let { reportHangup(it) }
        return orphan
    }

    /** Linear 0–1 levels of what is sent and received, for the speaking rings; null where unknown. */
    fun readAudioLevels(done: (local: Double?, remote: Double?) -> Unit) {
        val connection = pc ?: return done(null, null)
        connection.getStats { report ->
            var local: Double? = null
            var remote: Double? = null
            for (stats in report.statsMap.values) {
                if (stats.members["kind"] != "audio") continue
                val level = (stats.members["audioLevel"] as? Number)?.toDouble() ?: continue
                when (stats.type) {
                    "media-source" -> local = level
                    "inbound-rtp" -> remote = level
                }
            }
            onMain { done(local, remote) }
        }
    }

    /** With the app in the background Android takes the camera away, and the page is frozen. */
    fun setInForeground(foreground: Boolean) {
        isInForeground = foreground
        camera?.setSuspended(!foreground)
        if (foreground) hangups.deliverPending()
        applyKeepAlive()
    }

    /**
     * For the whole call, not only in the background: a page woken in front of a socket that died
     * while it was frozen can take ~30 s to notice and reclaim the call, longer than the server's
     * window. The server ignores keep-alives while the socket is alive. Only for a call with media
     * and its key.
     */
    private fun applyKeepAlive() {
        val current = owner
        val key = current?.endKey
        val serverUrl = current?.serverUrl
        val interval = current?.keepAliveMs
        if (pc == null || key == null || serverUrl == null || interval == null) {
            keepAlive.stop()
            return
        }
        keepAlive.start(CallKeepAlive.Target(current.callId, key, serverUrl), interval)
    }

    /**
     * The engine is done for good (its activity is going away). After the call's goodbye flush and
     * close (teardown), the factory, its audio module and the GL context go too: a new activity in
     * the same process builds its own, and these would stay until the process dies.
     */
    fun release() {
        teardown()
        mainHandler.postDelayed({
            if (factoryLazy.isInitialized()) factory.dispose()
            audioDevice?.release()
            audioDevice = null
            if (eglLazy.isInitialized()) eglBase.release()
        }, BYE_FLUSH_DELAY_MS + RELEASE_AFTER_CLOSE_MS)
    }

    /** Releases the microphone, camera and connection, telling the peer. Safe to call twice. */
    fun teardown() {
        generation++
        val connection = pc
        val channel = control
        deadCallCheck?.cancel()
        deadCallCheck = null
        keepAlive.stop()
        // Renderers go before the tracks they draw.
        if (remoteVideo != null) listener.onRemoteVideoTrack(null)
        if (videoTrack != null) listener.onLocalVideoTrack(null)
        camera?.release()
        camera = null
        owner = null
        pc = null
        rtcConfig = null
        control = null
        remoteAudio = null
        remoteVideo = null
        remoteGain = 1.0
        remoteDeafened = false
        micEnabled = true
        makingOffer = false
        negotiationArmed = false
        audioRouting?.stop()
        audioRouting = null

        val track = audioTrack
        val source = audioSource
        val vTrack = videoTrack
        val vSource = videoSource
        audioTrack = null
        audioSource = null
        videoTrack = null
        videoSource = null
        val close = {
            channel?.unregisterObserver()
            channel?.dispose()
            connection?.dispose()
            track?.dispose()
            source?.dispose()
            vTrack?.dispose()
            vSource?.dispose()
        }
        // Tell the peer directly: the server cannot reach its page if that page is frozen.
        val said = channel != null && channel.state() == DataChannel.State.OPEN &&
            channel.send(DataChannel.Buffer(ByteBuffer.wrap(BYE.toByteArray()), false))
        if (said) {
            // The goodbye needs a moment on the wire before the connection closes under it. Not on
            // [scope]: an activity's destroy tears the call down and cancels the scope right after,
            // and the connection, mic and audio module would never be released.
            mainHandler.postDelayed({ close() }, BYE_FLUSH_DELAY_MS)
        } else {
            close()
        }
    }

    // ─── internals ───

    private fun createFactory(): PeerConnectionFactory {
        // LiveKit loads and initializes the same WebRTC build once per process.
        LiveKit.init(appContext)
        val hardware = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
        val adm = JavaAudioDeviceModule.builder(appContext)
            .setUseHardwareAcousticEchoCanceler(hardware)
            .setUseHardwareNoiseSuppressor(hardware)
            // VOICE_COMMUNICATION is what echo cancellation needs.
            .setAudioSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .createAudioDeviceModule()
        audioDevice = adm
        return PeerConnectionFactory.builder()
            .setAudioDeviceModule(adm)
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(eglBase.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(eglBase.eglBaseContext))
            .createPeerConnectionFactory()
    }

    private fun addVideoTrack(connection: PeerConnection) {
        val source = factory.createVideoSource(false)
        val track = factory.createVideoTrack("mqvi-video", source)
        connection.addTrack(track, listOf(STREAM_ID))
        videoSource = source
        videoTrack = track
    }

    private fun startCamera() {
        val source = videoSource ?: return
        val track = videoTrack ?: return
        val gen = generation
        val built = CallCamera(appContext, eglBase, source, post = { block -> onMain(block) }) {
            if (gen == generation) cameraFailed()
        }
        camera = built
        built.setSuspended(!isInForeground)
        built.start()
        listener.onLocalVideoTrack(track)
    }

    /** Turns the video off and tells the page, so the button and the peer stop showing a picture. */
    private fun cameraFailed() {
        val track = videoTrack ?: return
        val callId = owner?.callId ?: return
        track.setEnabled(false)
        camera?.stop()
        listener.onLocalVideoTrack(null)
        listener.onLocalVideo(callId, false)
    }

    private fun createOffer(connection: PeerConnection) {
        if (connection !== pc || makingOffer) return
        makingOffer = true
        connection.createOffer(object : SdpCallback() {
            override fun onCreateSuccess(offer: SessionDescription) = onMain {
                if (connection !== pc) return@onMain
                connection.setLocalDescription(object : SdpCallback() {
                    override fun onSetSuccess() = onMain {
                        if (connection === pc) makingOffer = false
                        emitLocalDescription(connection, "offer", offer.description)
                    }

                    override fun onSetFailure(error: String?) = onMain {
                        if (connection === pc) makingOffer = false
                        Log.w(TAG, "setLocalDescription(offer): $error")
                    }
                }, offer)
            }

            override fun onCreateFailure(error: String?) = onMain {
                if (connection === pc) makingOffer = false
                Log.w(TAG, "createOffer: $error")
            }
        }, MediaConstraints())
    }

    /** Never retained: the page hands each to its current call only. */
    private fun emitLocalDescription(connection: PeerConnection, type: String, sdp: String) {
        if (connection !== pc) return
        val callId = owner?.callId ?: return
        listener.onLocalDescription(callId, type, sdp)
    }

    /**
     * With the page frozen nothing in JS can recover or end a call whose connection died (the peer
     * hung up, the network went). If it is still dead after a while in the background, this side
     * ends it: media off, the hang-up sent; the page learns when it wakes.
     */
    private fun watchForDeadCall(connection: PeerConnection, callId: String, state: PeerConnection.PeerConnectionState) {
        if (state == PeerConnection.PeerConnectionState.CONNECTED) {
            deadCallCheck?.cancel()
            deadCallCheck = null
            return
        }
        val dead = state == PeerConnection.PeerConnectionState.FAILED || state == PeerConnection.PeerConnectionState.DISCONNECTED
        if (!dead || deadCallCheck != null) return
        scheduleDeadCallCheck(connection, callId, BACKGROUND_DEAD_CALL_DELAY_MS)
    }

    /** In the foreground the page recovers or ends the call itself, but it can freeze any moment after. */
    private fun scheduleDeadCallCheck(connection: PeerConnection, callId: String, delayMs: Long) {
        deadCallCheck?.cancel()
        deadCallCheck = scope.launch {
            delay(delayMs)
            if (connection !== pc || owner?.callId != callId) return@launch
            deadCallCheck = null
            if (connection.connectionState() == PeerConnection.PeerConnectionState.CONNECTED) return@launch
            if (isInForeground) {
                scheduleDeadCallCheck(connection, callId, BACKGROUND_DEAD_CALL_DELAY_MS)
                return@launch
            }
            Log.i(TAG, "no connection in the background; ending the call")
            val ending = owner
            listener.onConnectionState(callId, "closed")
            teardown()
            ending?.let { reportHangup(it) }
        }
    }

    private fun reportHangup(ending: Owner) {
        val key = ending.endKey ?: return
        val serverUrl = ending.serverUrl ?: return
        hangups.report(PendingHangups.Hangup(ending.callId, key, serverUrl, System.currentTimeMillis()))
    }

    private fun onMain(block: () -> Unit) {
        scope.launch { block() }
    }

    /** WebRTC's observer, on its signalling thread. Events from a connection this call let go of are dropped. */
    private inner class Observer : PeerConnection.Observer {
        /** Set right after creation, before WebRTC raises any event for it. */
        var connection: PeerConnection? = null

        private fun owned(block: (PeerConnection, String) -> Unit) = onMain {
            val current = pc ?: return@onMain
            if (connection !== current) return@onMain
            val callId = owner?.callId ?: return@onMain
            block(current, callId)
        }

        override fun onIceCandidate(candidate: IceCandidate) = owned { _, callId ->
            listener.onIceCandidate(callId, candidate.sdp, candidate.sdpMid ?: "", candidate.sdpMLineIndex)
        }

        override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) = owned { connection, callId ->
            listener.onConnectionState(callId, nameOf(newState))
            watchForDeadCall(connection, callId, newState)
        }

        override fun onAddTrack(receiver: RtpReceiver, mediaStreams: Array<out MediaStream>) {
            val track = receiver.track()
            owned { _, callId ->
                when (track) {
                    is AudioTrack -> {
                        remoteAudio = track
                        track.setVolume(effectiveRemoteGain)
                    }
                    is VideoTrack -> {
                        remoteVideo = track
                        listener.onRemoteVideoTrack(track)
                        listener.onRemoteVideo(callId, true)
                    }
                }
            }
        }

        override fun onRemoveTrack(receiver: RtpReceiver) {
            val track = receiver.track() as? VideoTrack ?: return
            owned { _, callId ->
                if (remoteVideo !== track) return@owned
                remoteVideo = null
                listener.onRemoteVideoTrack(null)
                listener.onRemoteVideo(callId, false)
            }
        }

        override fun onRenegotiationNeeded() = owned { connection, _ ->
            // Only the caller offers (no glare), and only after start's initial offer.
            if (isCaller && negotiationArmed && connection.signalingState() == PeerConnection.SignalingState.STABLE) {
                createOffer(connection)
            }
        }

        override fun onSignalingChange(state: PeerConnection.SignalingState) = Unit
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) = Unit
        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) = Unit
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) = Unit
        override fun onAddStream(stream: MediaStream) = Unit
        override fun onRemoveStream(stream: MediaStream) = Unit
        override fun onDataChannel(channel: DataChannel) = Unit
    }

    /** The peer hung up. Ended here even while the page is frozen; it learns on waking. */
    private inner class ControlObserver(private val channel: DataChannel) : DataChannel.Observer {
        override fun onMessage(buffer: DataChannel.Buffer) {
            if (buffer.binary) return
            val bytes = ByteArray(buffer.data.remaining()).also { buffer.data.get(it) }
            if (String(bytes) != BYE) return
            onMain {
                if (control !== channel) return@onMain
                val callId = owner?.callId ?: return@onMain
                listener.onPeerHungUp(callId)
                teardown()
            }
        }

        override fun onBufferedAmountChange(previousAmount: Long) = Unit
        override fun onStateChange() = Unit
    }

    /** Every SDP callback is optional here; WebRTC calls them on its signalling thread. */
    private open class SdpCallback : SdpObserver {
        override fun onCreateSuccess(description: SessionDescription) = Unit
        override fun onSetSuccess() = Unit
        override fun onCreateFailure(error: String?) = Unit
        override fun onSetFailure(error: String?) = Unit
    }

    companion object {
        private const val TAG = "P2PCallEngine"
        private const val STREAM_ID = "mqvi"
        private const val CONTROL_LABEL = "mqvi-control"
        private const val BYE = "bye"
        private const val BYE_FLUSH_DELAY_MS = 250L
        /** The release runs after teardown's delayed close: both are posted on the main handler. */
        private const val RELEASE_AFTER_CLOSE_MS = 50L
        /** How long a dead connection is left alone in the background before this side ends it. */
        private const val BACKGROUND_DEAD_CALL_DELAY_MS = 20_000L
        /** A call that has not connected by now is given up, as the page's first-connect window does. */
        private const val FIRST_CONNECT_DELAY_MS = 60_000L

        /** Matches what the web engine asks getUserMedia for. */
        private fun audioConstraints() = MediaConstraints().apply {
            mandatory.add(MediaConstraints.KeyValuePair("googEchoCancellation", "true"))
            mandatory.add(MediaConstraints.KeyValuePair("googNoiseSuppression", "true"))
            mandatory.add(MediaConstraints.KeyValuePair("googAutoGainControl", "true"))
        }

        fun iceServer(urls: List<String>, username: String?, credential: String?): PeerConnection.IceServer =
            PeerConnection.IceServer.builder(urls).apply {
                username?.let { setUsername(it) }
                credential?.let { setPassword(it) }
            }.createIceServer()
    }
}
