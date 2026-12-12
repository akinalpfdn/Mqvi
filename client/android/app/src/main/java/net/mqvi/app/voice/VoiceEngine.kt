package net.mqvi.app.voice

import android.content.Context
import android.content.pm.ApplicationInfo
import android.util.Log
import io.livekit.android.ConnectOptions
import io.livekit.android.AudioOptions
import io.livekit.android.LiveKit
import io.livekit.android.LiveKitOverrides
import io.livekit.android.RoomOptions
import io.livekit.android.e2ee.BaseKeyProvider
import io.livekit.android.e2ee.E2EEOptions
import io.livekit.android.audio.AudioProcessorOptions
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room
import io.livekit.android.renderer.TextureViewRenderer
import io.livekit.android.room.participant.Participant
import io.livekit.android.room.participant.ParticipantPermission
import io.livekit.android.room.participant.RemoteParticipant
import io.livekit.android.room.track.RemoteAudioTrack
import io.livekit.android.room.track.RemoteTrackPublication
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.TrackPublication
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.CancellationException
import livekit.LivekitModels
import livekit.org.webrtc.FrameCryptor
import livekit.org.webrtc.FrameCryptorAlgorithm
import livekit.org.webrtc.FrameCryptorFactory
import net.mqvi.app.voice.dsp.MicProcessor
import net.mqvi.app.voice.dsp.NoiseReduction
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * Channel voice in a native LiveKit room.
 *
 * In the WebView the call stopped with the screen off: with no audio flowing, the WebView froze the
 * page about a minute after it was hidden, and nothing played until the screen came back (measured,
 * 2026-12-07). Here the call lives in the app process, kept alive by VoiceCallService.
 *
 * No Capacitor types: NativeVoicePlugin adapts it to the page, so another app framework can drive the
 * same engine. Main thread only; `scope` (main dispatcher) carries each room's event collection, which
 * lives as long as the room. Mirrors iOS NativeVoicePlugin.swift.
 */
class VoiceEngine(
    context: Context,
    private val listener: Listener,
    private val scope: CoroutineScope,
) {

    interface Listener {
        /** Everyone speaking now, this device included, sent whole on every change. */
        fun onActiveSpeakers(identities: List<String>)

        /** The room dropped by itself: the SDK's reconnects ran out or the server removed us. */
        fun onDisconnected(error: String)

        /** Every screen share published in the room, watched or not, sent whole on every change. */
        fun onScreenShares(shares: List<ScreenShare>)

        /**
         * A watched share's video arrived, or went away (null). Draw it in renderers prepared with
         * [initRenderer], and let go of them on null: their GL context goes with the room.
         */
        fun onScreenShareVideo(userId: String, track: VideoTrack?)

        /** The server moved us and this engine followed by itself: the call is in [move]'s room now. */
        fun onMoved(move: VoiceMove)

        /**
         * The server moved us but the target room could not be joined: the call is down. The page's
         * own move path (the force-move event) is what is left.
         */
        fun onMoveFailed(move: VoiceMove, error: String)
    }

    /** A screen share in the room; [userId] is the sharer's, with a `{id}_ss` helper resolved. */
    data class ScreenShare(val userId: String, val identity: String, val trackName: String)

    private val appContext = context.applicationContext
    // Join, subscription and move traces name users: debug builds only.
    private val traces = appContext.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0

    private val micProcessor = MicProcessor()
    private var room: Room? = null
    private var roomEvents: Job? = null
    private var isDeafened = false
    // The page's mic switch. A server mute takes the publish permission away; when it comes back the
    // mic is turned on again from this, as the web does on ParticipantPermissionsChanged.
    private var micWanted = false
    // Our cryptors on encrypted shares, by publication sid (decryptOnly).
    private val decryptors = HashMap<String, FrameCryptor>()
    // The room whose connect() is still running: a mic switch meanwhile is only recorded, and
    // connect publishes what is wanted once it is in.
    private var connecting: Room? = null
    // The room whose connect() has not returned, publishing included: a move then would release it
    // under its own setup, so it is left to the page's move path.
    private var joining: Room? = null
    // The last move followed. The server numbers moves from its start time, so this only grows.
    private var lastMoveSeq = 0L
    // The current room's E2EE passphrase: the key a move's sealed target passphrase opens with.
    private var roomPassphrase: String? = null
    // This user's key for authenticating moves (hex), from the page's connect; it is the same in every room.
    var moveKey: String? = null

    // The page's watch list, by user id. Kept across rooms like the gains.
    private var watchedShares: Set<String> = emptySet()
    private var screenShares: List<ScreenShare> = emptyList()
    private val shareVideos = HashMap<String, VideoTrack>()
    // With the app in the background nobody sees a share: its video is paused at the server, its audio plays on.
    private var isInForeground = true

    // Playout gain per identity, computed by the page (utils/remoteAudioGain.ts). Kept across rooms:
    // they are the user's settings, and a track that arrives later picks them up.
    private var microphoneGains: Map<String, Double> = emptyMap()
    private var screenShareGains: Map<String, Double> = emptyMap()
    private var fallbackGain = 1.0

    val isConnected: Boolean
        get() = room?.state == Room.State.CONNECTED

    /** [e2eePassphrase]: the room's key, to decrypt what is published encrypted (see [decryptOnly]). */
    suspend fun connect(url: String, token: String, isMuted: Boolean, isDeafened: Boolean, e2eePassphrase: String?) {
        // Ownership is dropped first, so the old room's disconnect is not reported as a drop.
        releaseRoom()
        // The mic chain (input volume, noise reduction, sensitivity gate) runs after WebRTC's own
        // processing, in every room this engine makes.
        // The key provider is native WebRTC: the library must be loaded before it is built.
        LiveKit.init(appContext)
        val newRoom = LiveKit.create(
            appContext,
            options = RoomOptions(e2eeOptions = e2eePassphrase?.let(::decryptOnlyOptions)),
            overrides = LiveKitOverrides(
                audioOptions = AudioOptions(
                    audioProcessorOptions = AudioProcessorOptions(capturePostProcessor = micProcessor),
                ),
            ),
        )
        room = newRoom
        roomPassphrase = e2eePassphrase
        this.isDeafened = isDeafened
        micWanted = !isMuted
        connecting = newRoom
        joining = newRoom
        roomEvents = scope.launch { newRoom.events.collect { event -> onRoomEvent(newRoom, event) } }
        try {
            // Subscriptions are explicit, as on the web: microphones always (unless deafened), screen
            // shares only while watched — and watching does not exist in native voice yet (NAT-05).
            newRoom.connect(url, token, ConnectOptions(autoSubscribe = false))
            // Left or replaced while connecting: this room is no longer the call.
            if (room !== newRoom) throw CancellationException("voice room replaced while connecting")
            // Before anything is published or subscribed: no cryptor runs unless decryptOnly turns it on.
            newRoom.e2eeManager?.enableE2EE(false)
            // What is wanted now, not at the call: a mute pressed while connecting must hold.
            connecting = null
            newRoom.localParticipant.setMicrophoneEnabled(micWanted)
            trace { "joined: ${describeRemotes(newRoom)} deafened=$isDeafened" }
            applyMicSubscriptions(newRoom)
            applyShareSubscriptions(newRoom)
            publishScreenShares(newRoom)
        } catch (e: Exception) {
            val replaced = room !== newRoom
            if (connecting === newRoom) connecting = null
            if (!replaced) releaseRoom()
            // Left or replaced mid-connect, the SDK may still fail its own way (a timeout): not a failure of the call.
            if (replaced && e !is CancellationException) {
                throw CancellationException("voice room replaced while connecting").apply { initCause(e) }
            }
            throw e
        } finally {
            if (joining === newRoom) joining = null
        }
    }

    fun disconnect() {
        releaseRoom()
    }

    /** The page's voice settings: noise reduction mode, sensitivity 0..100, input volume in percent. */
    fun setAudioProcessing(mode: NoiseReduction, sensitivity: Int, inputVolume: Int) {
        micProcessor.update(mode, sensitivity, inputVolume)
    }

    /** The engine is done for good (the app is going away). */
    fun close() {
        releaseRoom()
        micProcessor.release()
    }

    suspend fun setMicEnabled(enabled: Boolean): Boolean {
        val current = room ?: throw IllegalStateException("Not connected")
        micWanted = enabled
        if (connecting === current) return enabled
        return current.localParticipant.setMicrophoneEnabled(enabled)
    }

    /** Deafened, no microphone is received; screen-share audio follows the gains. */
    fun setDeafened(deafened: Boolean) {
        isDeafened = deafened
        room?.let { applyMicSubscriptions(it) }
    }

    /** Screen shares (video and audio) are received from these users only. */
    fun setWatchedScreenShares(userIds: Set<String>) {
        watchedShares = userIds
        room?.let { applyShareSubscriptions(it) }
    }

    /** Screen-share video is sent only while the app is on screen; share audio is not affected. */
    fun setInForeground(foreground: Boolean) {
        isInForeground = foreground
        room?.remoteParticipants?.values?.forEach { participant ->
            participant.trackPublications.values.forEach { publication ->
                if (publication.source == Track.Source.SCREEN_SHARE) (publication as? RemoteTrackPublication)?.setEnabled(foreground)
            }
        }
    }

    /** The shares published in the room now (what [Listener.onScreenShares] last sent). */
    fun currentScreenShares(): List<ScreenShare> = screenShares

    /** Prepares a renderer for this room's video; false without a room. */
    fun initRenderer(view: TextureViewRenderer): Boolean {
        val current = room ?: return false
        current.initVideoRenderer(view)
        return true
    }

    /**
     * The receiving end's cumulative counters for a watched share's video (inbound-rtp), as the
     * page's stats overlay reads them on the web; null without frames yet.
     */
    fun readScreenShareStats(userId: String, callback: (Map<String, Any>?) -> Unit) {
        val track = shareVideos[userId] ?: return callback(null)
        track.getRTCStats { report ->
            val stats = report?.statsMap?.values
            val inbound = stats?.firstOrNull { it.type == "inbound-rtp" && it.members["kind"] == "video" }
            val result = inbound?.let {
                val members = it.members
                val codec = (members["codecId"] as? String)?.let { id -> report.statsMap[id] }
                buildMap {
                    put("timestamp", it.timestampUs / 1000.0)
                    listOf("framesDecoded", "bytesReceived", "frameWidth", "frameHeight", "framesDropped").forEach { key ->
                        (members[key] as? Number)?.let { value -> put(key, value.toDouble()) }
                    }
                    (members["decoderImplementation"] as? String)?.let { value -> put("decoderImplementation", value) }
                    (codec?.members?.get("mimeType") as? String)?.let { value -> put("mimeType", value) }
                }
            }
            // Stats arrive on a WebRTC thread.
            scope.launch { callback(result) }
        }
    }

    /** Everyone's volume as the page sets it: per-user volume times master, zero while deafened. */
    fun setRemoteVolumes(microphone: Map<String, Double>, screenShare: Map<String, Double>, fallback: Double) {
        microphoneGains = microphone
        screenShareGains = screenShare
        fallbackGain = fallback
        room?.remoteParticipants?.values?.forEach { applyGains(it) }
    }

    /**
     * The round trip to the media server in ms, from the receiving connection's nominated ICE
     * candidate pair (as the web path reads it); null when there is none yet.
     */
    fun readRtt(callback: (Int?) -> Unit) {
        val current = room ?: return callback(null)
        current.getSubscriberRTCStats { report ->
            val seconds = report.statsMap.values.firstNotNullOfOrNull { stats ->
                val rtt = stats.members["currentRoundTripTime"] as? Double
                if (stats.type == "candidate-pair" && stats.members["nominated"] == true && rtt != null && rtt > 0) rtt else null
            }
            // Stats arrive on a WebRTC thread.
            scope.launch { callback(seconds?.let { Math.round(it * 1000).toInt() }) }
        }
    }

    private fun releaseRoom() {
        val old = room ?: return
        room = null
        roomEvents?.cancel()
        roomEvents = null
        forgetScreenShares()
        dropDecryptors()
        old.disconnect()
        old.release()
    }

    /** Before the room goes: its renderers' GL context goes with it. */
    private fun forgetScreenShares() {
        shareVideos.keys.toList().forEach { userId ->
            shareVideos.remove(userId)
            listener.onScreenShareVideo(userId, null)
        }
        if (screenShares.isNotEmpty()) {
            screenShares = emptyList()
            listener.onScreenShares(screenShares)
        }
    }

    private fun onRoomEvent(eventRoom: Room, event: RoomEvent) {
        if (eventRoom !== room) return
        when (event) {
            is RoomEvent.ActiveSpeakersChanged ->
                listener.onActiveSpeakers(event.speakers.mapNotNull { it.identity?.value })
            is RoomEvent.TrackSubscribed -> {
                trace { "subscribed: ${event.participant.identity?.value} ${event.publication.source}" }
                decryptOnly(eventRoom, event)
                // A new track plays at unity gain: someone joined, or everyone came back after a deafen.
                applyGain(event.publication, event.participant)
                val video = event.track as? VideoTrack
                if (video != null && event.publication.source == Track.Source.SCREEN_SHARE) {
                    if (!isInForeground) (event.publication as? RemoteTrackPublication)?.setEnabled(false)
                    val userId = userIdOf(event.participant) ?: return
                    shareVideos[userId] = video
                    listener.onScreenShareVideo(userId, video)
                }
            }
            is RoomEvent.TrackUnsubscribed -> {
                dropDecryptor(event.publications.sid)
                if (event.publications.source != Track.Source.SCREEN_SHARE) return
                val userId = userIdOf(event.participant) ?: return
                if (shareVideos[userId] === event.track) {
                    shareVideos.remove(userId)
                    listener.onScreenShareVideo(userId, null)
                }
            }
            // A track published after we joined: a mic is received unless deafened, a share while watched.
            is RoomEvent.TrackPublished -> {
                val publication = event.publication as? RemoteTrackPublication ?: return
                trace { "published: ${event.participant.identity?.value} ${event.publication.source}" }
                applySubscription(publication, event.participant)
                if (publication.source == Track.Source.SCREEN_SHARE) publishScreenShares(eventRoom)
            }
            is RoomEvent.TrackUnpublished ->
                if (event.publication.source == Track.Source.SCREEN_SHARE) publishScreenShares(eventRoom)
            is RoomEvent.ParticipantDisconnected -> publishScreenShares(eventRoom)
            // The SDK raises no TrackPublished for a publication that arrives while the room is not
            // CONNECTED, and connect() returns before it is: the scan at the end of connect() can miss it
            // (2.31.0 Room.getOrCreateRemoteParticipant). Scanned again once connected, and after a reconnect.
            is RoomEvent.Connected, is RoomEvent.Reconnected -> {
                applyMicSubscriptions(eventRoom)
                applyShareSubscriptions(eventRoom)
                publishScreenShares(eventRoom)
            }
            // A participant whose first update already lists tracks: their TrackPublished may be gone with it.
            is RoomEvent.ParticipantConnected -> {
                event.participant.trackPublications.values.forEach { publication ->
                    (publication as? RemoteTrackPublication)?.let { applySubscription(it, event.participant) }
                }
                publishScreenShares(eventRoom)
            }
            is RoomEvent.ParticipantPermissionsChanged ->
                if (event.participant === eventRoom.localParticipant) restoreMic(eventRoom, event.newPermissions)
            is RoomEvent.DataReceived -> if (event.topic == VoiceMove.TOPIC) onMoveMessage(eventRoom, event)
            is RoomEvent.Disconnected -> {
                room = null
                // Room.events never completes: left running, this collector would hold the old
                // room until the plugin goes. Cancelling it from inside stops it at its next suspension.
                val events = roomEvents
                roomEvents = null
                forgetScreenShares()
                dropDecryptors()
                listener.onDisconnected(event.error?.message ?: event.reason.name)
                // Not from inside this room's own event collection.
                scope.launch { eventRoom.release() }
                events?.cancel()
            }
            else -> Unit
        }
    }

    /**
     * Follows a move the server handed over in this room. Only the server may send one: a member's
     * packet carries its identity (stamped by the SFU), and a move from a member could send our
     * microphone to a room of its choosing.
     */
    private fun onMoveMessage(eventRoom: Room, event: RoomEvent.DataReceived) {
        if (event.participant != null || !event.participantIdentity.isNullOrEmpty()) {
            Log.w(TAG, "move ignored: sent by ${event.participantIdentity}, not the server")
            return
        }
        val parsed = VoiceMove.parse(event.data, moveKey)
        if (parsed == null) {
            Log.w(TAG, "move ignored: not understood, or not signed with this user's key")
            return
        }
        val move = parsed.withPassphraseFrom(roomPassphrase)
        if (parsed.e2eeSealed != null && move.e2eePassphrase == null) {
            Log.w(TAG, "move passphrase does not open with this room's; joining without it")
        }
        trace { "move passphrase: sealed=${parsed.e2eeSealed != null} opened=${move.e2eePassphrase != null} roomKey=${roomPassphrase != null}" }
        if (move.seq <= lastMoveSeq) return
        if (joining === eventRoom) {
            Log.w(TAG, "move ignored: the room is still being joined; seq=${move.seq}")
            return
        }
        lastMoveSeq = move.seq
        trace { "following move seq=${move.seq} to channel ${move.channelId}" }
        // Not from inside this room's own event collection: connect() releases the room first.
        scope.launch {
            if (room !== eventRoom) return@launch // left or replaced meanwhile
            try {
                // The switches as they are now, not when the message arrived.
                connect(move.url, move.token, !micWanted, isDeafened, move.e2eePassphrase)
                listener.onMoved(move)
            } catch (e: CancellationException) {
                // The page connected or left meanwhile: that is the call now.
            } catch (e: Exception) {
                Log.w(TAG, "move to channel ${move.channelId} failed: ${e.javaClass.simpleName}")
                listener.onMoveFailed(move, e.message ?: e.javaClass.simpleName)
            }
        }
    }

    /** Server unmute: the mic permission is back, and the page still wants the mic on. */
    private fun restoreMic(eventRoom: Room, permissions: ParticipantPermission?) {
        if (!micWanted || !mayPublishMic(permissions) || eventRoom.localParticipant.isMicrophoneEnabled) return
        scope.launch {
            if (room !== eventRoom || !micWanted) return@launch
            try {
                eventRoom.localParticipant.setMicrophoneEnabled(true)
                // Muted by the user while this was publishing: the user's switch wins.
                if (room === eventRoom && !micWanted) eventRoom.localParticipant.setMicrophoneEnabled(false)
            } catch (e: Exception) {
                Log.w(TAG, "mic not restored after the permission change: ${e.javaClass.simpleName}")
            }
        }
    }

    /**
     * Decrypts a track published encrypted, and only that. The desktop's smooth shares are E2EE
     * (native/game-capture, AES-GCM with the room passphrase); every other track in the room is
     * not, and LiveKit's E2EE manager is all or nothing: on, it would try to decrypt the plain
     * microphones and drop them. So the manager is kept off (connect), our publications declare no
     * encryption, and the receiver of an encrypted track gets a cryptor of its own, switched on.
     */
    private fun decryptOnly(eventRoom: Room, event: RoomEvent.TrackSubscribed) {
        val encryption = event.publication.encryptionType
        val manager = eventRoom.e2eeManager
        if (manager == null) {
            if (encryption != LivekitModels.Encryption.Type.NONE) trace { "no key for ${event.participant.identity?.value} ${event.publication.source} ($encryption)" }
            return
        }
        if (encryption == LivekitModels.Encryption.Type.NONE) return
        val identity = event.participant.identity?.value ?: return
        val receiver = LiveKitInternals.receiverOf(event.track)
        if (receiver == null) {
            trace { "no receiver for $identity ${event.publication.source}" }
            return
        }
        // The room already gave this receiver one of the manager's cryptors, off. It is replaced by
        // one of ours: since 2.31.0 every write of `manager.enabled` reaches all of the manager's
        // cryptors at once, so switching one on through it switched it off again with the rest.
        manager.removeSubscribedTrack(event.track, event.publication, event.participant, eventRoom)
        val cryptor = FrameCryptorFactory.createFrameCryptorForRtpReceiver(
            manager.peerConnectionFactory,
            receiver,
            identity,
            FrameCryptorAlgorithm.AES_GCM,
            manager.keyProvider.rtcKeyProvider,
        )
        cryptor.keyIndex = manager.keyProvider.getLatestKeyIndex(identity)
        if (traces) {
            cryptor.setObserver { participant, state -> Log.i(TAG, "decryption $participant ${event.publication.source}: $state") }
        }
        cryptor.isEnabled = true
        trace { "decrypting $identity ${event.publication.source} keyIndex=${cryptor.keyIndex}" }
        decryptors.remove(event.publication.sid)?.dispose()
        decryptors[event.publication.sid] = cryptor
    }

    /** Before its receiver goes (unsubscribed) or its factory goes (room released). */
    private fun dropDecryptor(publicationSid: String) {
        decryptors.remove(publicationSid)?.dispose()
    }

    private fun dropDecryptors() {
        decryptors.values.forEach { it.dispose() }
        decryptors.clear()
    }

    // Each setSubscribed is a signal message, so a change touches only the sources it is about.
    private fun applyMicSubscriptions(current: Room) = applySubscriptions(current, setOf(Track.Source.MICROPHONE))

    private fun applyShareSubscriptions(current: Room) =
        applySubscriptions(current, setOf(Track.Source.SCREEN_SHARE, Track.Source.SCREEN_SHARE_AUDIO))

    private fun applySubscriptions(current: Room, sources: Set<Track.Source>) {
        current.remoteParticipants.values.forEach { participant ->
            participant.trackPublications.values.forEach { publication ->
                if (publication.source in sources) {
                    (publication as? RemoteTrackPublication)?.let { applySubscription(it, participant) }
                }
            }
        }
    }

    private inline fun trace(message: () -> String) {
        if (traces) Log.i(TAG, message())
    }

    /** Who is in the room and what they publish, for the log. */
    private fun describeRemotes(current: Room): String =
        current.remoteParticipants.values.joinToString(prefix = "[", postfix = "]") { participant ->
            "${participant.identity?.value}:" + participant.trackPublications.values.joinToString(",") { "${it.source}" }
        }

    private fun applySubscription(publication: RemoteTrackPublication, participant: Participant) {
        when (publication.source) {
            Track.Source.MICROPHONE -> publication.setSubscribed(!isDeafened)
            Track.Source.SCREEN_SHARE, Track.Source.SCREEN_SHARE_AUDIO ->
                publication.setSubscribed(userIdOf(participant)?.let { it in watchedShares } == true)
            else -> Unit
        }
    }

    private fun publishScreenShares(current: Room) {
        val shares = current.remoteParticipants.values.flatMap { participant ->
            val userId = userIdOf(participant) ?: return@flatMap emptyList()
            participant.trackPublications.values
                .filter { it.source == Track.Source.SCREEN_SHARE }
                .map { ScreenShare(userId, participant.identity?.value ?: userId, it.name) }
        }
        if (shares == screenShares) return
        screenShares = shares
        listener.onScreenShares(shares)
    }

    private fun applyGains(participant: RemoteParticipant) {
        participant.trackPublications.values.forEach { applyGain(it, participant) }
    }

    /** The user behind a participant: a phone's share joins as `{userId}_ss`. */
    private fun userIdOf(participant: Participant): String? =
        participant.identity?.value?.removeSuffix(SCREEN_SHARE_SUFFIX)

    /** Only a subscribed audio track has a volume; the rest wait for TrackSubscribed. */
    private fun applyGain(publication: TrackPublication, participant: RemoteParticipant) {
        val identity = participant.identity?.value ?: return
        val track = publication.track as? RemoteAudioTrack ?: return
        when (publication.source) {
            Track.Source.MICROPHONE -> track.setVolume(microphoneGains[identity] ?: fallbackGain)
            Track.Source.SCREEN_SHARE_AUDIO -> track.setVolume(screenShareGains[identity] ?: fallbackGain)
            else -> Unit
        }
    }

    private companion object {
        const val TAG = "VoiceEngine"

        /** utils/constants.ts SCREEN_SHARE_IDENTITY_SUFFIX. */
        const val SCREEN_SHARE_SUFFIX = "_ss"

        /** An empty source list allows every source (LiveKit). */
        fun mayPublishMic(permissions: ParticipantPermission?): Boolean =
            permissions != null && permissions.canPublish &&
                (permissions.canPublishSources.isEmpty() || Track.Source.MICROPHONE in permissions.canPublishSources)

        /**
         * The web clients' ExternalE2EEKeyProvider and the smooth helper's KeyProvider: a shared key,
         * PBKDF2 with the salt "LKFrameEncryptionKey" (LiveKit's defaults on every SDK). What we
         * publish is declared unencrypted, as it is.
         */
        fun decryptOnlyOptions(passphrase: String): E2EEOptions {
            val keys = BaseKeyProvider(enableSharedKey = true)
            keys.setSharedKey(passphrase)
            return E2EEOptions(keyProvider = keys, encryptionType = LivekitModels.Encryption.Type.NONE)
        }
    }
}
