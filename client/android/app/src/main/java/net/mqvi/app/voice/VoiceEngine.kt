package net.mqvi.app.voice

import android.content.Context
import io.livekit.android.LiveKit
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room
import io.livekit.android.room.participant.RemoteParticipant
import io.livekit.android.room.track.RemoteAudioTrack
import io.livekit.android.room.track.RemoteTrackPublication
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.TrackPublication
import kotlinx.coroutines.CancellationException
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
    }

    private val appContext = context.applicationContext

    private var room: Room? = null
    private var roomEvents: Job? = null
    private var isDeafened = false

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
        val newRoom = LiveKit.create(appContext)
        room = newRoom
        this.isDeafened = isDeafened
        roomEvents = scope.launch { newRoom.events.collect { event -> onRoomEvent(newRoom, event) } }
        try {
            newRoom.connect(url, token)
            // Left or replaced while connecting: this room is no longer the call.
            if (room !== newRoom) throw CancellationException("voice room replaced while connecting")
            newRoom.localParticipant.setMicrophoneEnabled(!isMuted)
            applySubscriptions(newRoom)
        } catch (e: Exception) {
            if (room === newRoom) releaseRoom()
            throw e
        }
    }

    fun disconnect() {
        releaseRoom()
    }

    suspend fun setMicEnabled(enabled: Boolean): Boolean {
        val current = room ?: throw IllegalStateException("Not connected")
        return current.localParticipant.setMicrophoneEnabled(enabled)
    }

    /** Deafened, no microphone is received; screen-share audio follows the gains. */
    fun setDeafened(deafened: Boolean) {
        isDeafened = deafened
        room?.let { applySubscriptions(it) }
    }

    /** Everyone's volume as the page sets it: per-user volume times master, zero while deafened. */
    fun setRemoteVolumes(microphone: Map<String, Double>, screenShare: Map<String, Double>, fallback: Double) {
        microphoneGains = microphone
        screenShareGains = screenShare
        fallbackGain = fallback
        room?.remoteParticipants?.values?.forEach { applyGains(it) }
    }

    private fun releaseRoom() {
        val old = room ?: return
        room = null
        roomEvents?.cancel()
        roomEvents = null
        old.disconnect()
        old.release()
    }

    private fun onRoomEvent(eventRoom: Room, event: RoomEvent) {
        if (eventRoom !== room) return
        when (event) {
            is RoomEvent.ActiveSpeakersChanged ->
                listener.onActiveSpeakers(event.speakers.mapNotNull { it.identity?.value })
            // A new track plays at unity gain: someone joined, or everyone came back after a deafen.
            is RoomEvent.TrackSubscribed -> applyGain(event.publication, event.participant)
            // Published while deafened: not received until the deafen ends.
            is RoomEvent.TrackPublished ->
                if (isDeafened && event.publication.source == Track.Source.MICROPHONE) {
                    (event.publication as? RemoteTrackPublication)?.setSubscribed(false)
                }
            is RoomEvent.Disconnected -> {
                room = null
                roomEvents = null
                listener.onDisconnected(event.error?.message ?: event.reason.name)
                // Not from inside this room's own event collection.
                scope.launch { eventRoom.release() }
            }
            else -> Unit
        }
    }

    private fun applySubscriptions(current: Room) {
        current.remoteParticipants.values.forEach { participant ->
            participant.trackPublications.values.forEach { publication ->
                if (publication.source == Track.Source.MICROPHONE) {
                    (publication as? RemoteTrackPublication)?.setSubscribed(!isDeafened)
                }
            }
        }
    }

    private fun applyGains(participant: RemoteParticipant) {
        participant.trackPublications.values.forEach { applyGain(it, participant) }
    }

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
}
