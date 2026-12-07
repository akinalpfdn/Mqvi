package net.mqvi.app.voice

import android.content.Context
import io.livekit.android.ConnectOptions
import io.livekit.android.AudioOptions
import io.livekit.android.LiveKit
import io.livekit.android.LiveKitOverrides
import io.livekit.android.audio.AudioProcessorOptions
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room
import io.livekit.android.renderer.TextureViewRenderer
import io.livekit.android.room.participant.Participant
import io.livekit.android.room.participant.RemoteParticipant
import io.livekit.android.room.track.RemoteAudioTrack
import io.livekit.android.room.track.RemoteTrackPublication
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.TrackPublication
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.CancellationException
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
    }

    /** A screen share in the room; [userId] is the sharer's, with a `{id}_ss` helper resolved. */
    data class ScreenShare(val userId: String, val identity: String, val trackName: String)

    private val appContext = context.applicationContext

    private val micProcessor = MicProcessor()
    private var room: Room? = null
    private var roomEvents: Job? = null
    private var isDeafened = false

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

    suspend fun connect(url: String, token: String, isMuted: Boolean, isDeafened: Boolean) {
        // Ownership is dropped first, so the old room's disconnect is not reported as a drop.
        releaseRoom()
        // The mic chain (input volume, noise reduction, sensitivity gate) runs after WebRTC's own
        // processing, in every room this engine makes.
        val newRoom = LiveKit.create(
            appContext,
            overrides = LiveKitOverrides(
                audioOptions = AudioOptions(
                    audioProcessorOptions = AudioProcessorOptions(capturePostProcessor = micProcessor),
                ),
            ),
        )
        room = newRoom
        this.isDeafened = isDeafened
        roomEvents = scope.launch { newRoom.events.collect { event -> onRoomEvent(newRoom, event) } }
        try {
            // Subscriptions are explicit, as on the web: microphones always (unless deafened), screen
            // shares only while watched — and watching does not exist in native voice yet (NAT-05).
            newRoom.connect(url, token, ConnectOptions(autoSubscribe = false))
            // Left or replaced while connecting: this room is no longer the call.
            if (room !== newRoom) throw CancellationException("voice room replaced while connecting")
            newRoom.localParticipant.setMicrophoneEnabled(!isMuted)
            applyMicSubscriptions(newRoom)
            applyShareSubscriptions(newRoom)
            publishScreenShares(newRoom)
        } catch (e: Exception) {
            if (room === newRoom) releaseRoom()
            throw e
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
                applySubscription(publication, event.participant)
                if (publication.source == Track.Source.SCREEN_SHARE) publishScreenShares(eventRoom)
            }
            is RoomEvent.TrackUnpublished ->
                if (event.publication.source == Track.Source.SCREEN_SHARE) publishScreenShares(eventRoom)
            is RoomEvent.ParticipantDisconnected -> publishScreenShares(eventRoom)
            is RoomEvent.Disconnected -> {
                room = null
                roomEvents = null
                forgetScreenShares()
                listener.onDisconnected(event.error?.message ?: event.reason.name)
                // Not from inside this room's own event collection.
                scope.launch { eventRoom.release() }
            }
            else -> Unit
        }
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
        /** utils/constants.ts SCREEN_SHARE_IDENTITY_SUFFIX. */
        const val SCREEN_SHARE_SUFFIX = "_ss"
    }
}
