package net.mqvi.app.voice

import io.livekit.android.room.Room
import io.livekit.android.room.participant.ParticipantPermission
import io.livekit.android.room.track.CameraPosition
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.RemoteTrackPublication
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.VideoCaptureParameter
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** The room owns capture. A page can only control the room it observed before a permission prompt. */
internal class RoomCameras(private val listener: VoiceEngine.Listener) {
    data class State(
        val generation: Int,
        val localId: String,
        val allowed: Boolean,
        val front: Boolean,
        val cameras: List<String>,
        val muted: List<String>,
        val reconnecting: Boolean,
    )

    private var room: Room? = null
    private var generation = 0
    private var hidden = emptySet<String>()
    private val feeds = mutableMapOf<String, VideoTrack>()
    private var front = true
    private var operations = Mutex()
    var state: State? = null
        private set

    fun attach(next: Room) {
        generation++
        room = next
        operations = Mutex()
        next.videoTrackCaptureDefaults = next.videoTrackCaptureDefaults.copy(
            position = CameraPosition.FRONT,
            captureParams = VideoCaptureParameter(1280, 720, 30),
        )
    }

    fun restorePosition(useFront: Boolean) {
        val current = room ?: return
        front = useFront
        current.videoTrackCaptureDefaults = current.videoTrackCaptureDefaults.copy(
            position = if (useFront) CameraPosition.FRONT else CameraPosition.BACK,
        )
    }

    fun detach() {
        room = null
        feeds.keys.toList().forEach { listener.onCameraVideo(it, null) }
        feeds.clear()
        hidden = emptySet()
        front = true
        state = null
        listener.onCameraState(null)
    }

    fun setHidden(expected: Int, ids: Set<String>) {
        val current = checkNotNull(room)
        check(expected == generation)
        hidden = ids
        refresh(current, subscribe = true)
    }

    suspend fun change(expected: Int, enabled: Boolean, flip: Boolean) = operations.withLock {
        val current = checkNotNull(room)
        check(expected == generation)
        val local = current.localParticipant
        check(!enabled || allowed(local.permissions))
        try {
            if (flip) {
                val track = local.getTrackPublication(Track.Source.CAMERA)?.track as? LocalVideoTrack
                check(track != null && local.isCameraEnabled)
                val desired = if (front) CameraPosition.BACK else CameraPosition.FRONT
                track.switchCamera(position = desired)
                front = !front
            } else {
                check(local.setCameraEnabled(enabled))
                check(current === room && expected == generation)
                if (enabled && !allowed(local.permissions)) {
                    local.setCameraEnabled(false)
                    error("Camera grant changed")
                }
            }
        } finally {
            refresh(current)
        }
    }

    fun refresh(current: Room, subscribe: Boolean = false) {
        if (room !== current) return
        val local = current.localParticipant
        val localId = local.identity?.value ?: return
        val permitted = allowed(local.permissions)
        val own = local.getTrackPublication(Track.Source.CAMERA)
        if (!permitted) own?.track?.let { local.unpublishTrack(it) }
        val cameras = mutableListOf<String>()
        val muted = mutableListOf<String>()
        val visible = mutableMapOf<String, VideoTrack>()
        if (permitted && local.isCameraEnabled) {
            (own?.track as? VideoTrack)?.let {
                cameras.add(localId)
                visible[localId] = it
            }
        }
        for (participant in current.remoteParticipants.values) {
            val id = participant.identity?.value ?: continue
            val mic = participant.getTrackPublication(Track.Source.MICROPHONE)
            if (remoteMicMuted(mic?.muted)) muted.add(id)
            val camera = participant.getTrackPublication(Track.Source.CAMERA) as? RemoteTrackPublication ?: continue
            if (subscribe) camera.setSubscribed(id !in hidden)
            if (camera.muted) continue
            cameras.add(id)
            if (id !in hidden) (camera.track as? VideoTrack)?.let { visible[id] = it }
        }
        for (id in feeds.keys - visible.keys) listener.onCameraVideo(id, null)
        for ((id, track) in visible) if (feeds[id] !== track) listener.onCameraVideo(id, track)
        feeds.clear()
        feeds.putAll(visible)
        val next = State(generation, localId, permitted, front, cameras, muted, current.state == Room.State.RECONNECTING)
        if (next != state) {
            state = next
            listener.onCameraState(next)
        }
    }

    companion object {
        // Joining muted publishes no mic. Local subscription and playback do not affect this badge.
        fun remoteMicMuted(publicationMuted: Boolean?): Boolean = publicationMuted ?: true

        suspend fun startForAnswer(state: State?, permitted: Boolean, publish: suspend (Int) -> Unit) {
            if (!permitted || state == null || !state.allowed || state.localId in state.cameras) return
            try {
                publish(state.generation)
            } catch (_: Exception) {
                // A camera failure must not hang up a connected audio call.
                currentCoroutineContext().ensureActive()
            }
        }

        // Older servers never granted a camera explicitly.
        fun allowed(permission: ParticipantPermission?): Boolean =
            permission != null && permission.canPublish && Track.Source.CAMERA in permission.canPublishSources
    }
}
