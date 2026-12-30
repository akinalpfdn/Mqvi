package net.mqvi.app.voice

import android.content.Context
import io.livekit.android.room.Room
import io.livekit.android.room.participant.ParticipantPermission
import io.livekit.android.room.track.CameraPosition
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.LocalVideoTrackOptions
import io.livekit.android.room.track.RemoteTrackPublication
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.VideoCaptureParameter
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import net.mqvi.app.camera.CameraEffect
import net.mqvi.app.camera.CameraEffectProcessor
import net.mqvi.app.camera.EffectHealth

/** The room owns capture. A page can only control the room it observed before a permission prompt. */
internal class RoomCameras(
    private val context: Context,
    private val scope: CoroutineScope,
    private val listener: VoiceEngine.Listener,
) {
    data class State(
        val generation: Int,
        val localId: String,
        val allowed: Boolean,
        val front: Boolean,
        val cameras: List<String>,
        val muted: List<String>,
        val reconnecting: Boolean,
        /** Lent to the photo screen: others see the camera again when it comes back. */
        val paused: Boolean = false,
    ) {
        /** Whether the camera belongs on the air, now or once it is back: what a new room has to go on with. */
        val isSending get() = paused || localId in cameras
    }

    private var room: Room? = null
    private var generation = 0
    private var hidden = emptySet<String>()
    private val feeds = mutableMapOf<String, VideoTrack>()
    private var own: OwnCamera<LocalVideoTrack>? = null
    private var lent = false
    var state: State? = null
        private set

    fun attach(next: Room) {
        generation++
        room = next
        own = OwnCamera(scope, Device(next), listener::onPreviewVideo, listener::onPreviewFailed, lent)
    }

    fun restorePosition(useFront: Boolean) {
        own?.front = useFront
    }

    fun detach() {
        room = null
        feeds.keys.toList().forEach { listener.onCameraVideo(it, null) }
        feeds.clear()
        // Its renderers are gone now.
        own?.leave()
        own = null
        hidden = emptySet()
        state = null
        listener.onCameraState(null)
    }

    fun setHidden(expected: Int, ids: Set<String>) {
        val current = checkNotNull(room)
        check(expected == generation)
        hidden = ids
        refresh(current, subscribe = true)
    }

    suspend fun change(expected: Int, enabled: Boolean, flip: Boolean) {
        val current = checkNotNull(room)
        val camera = checkNotNull(own)
        check(expected == generation)
        check(!enabled || allowed(current.localParticipant.permissions))
        try {
            when {
                flip -> camera.flip()
                enabled -> camera.goOnAir()
                else -> camera.goOffAir()
            }
            check(current === room)
        } finally {
            refresh(current)
        }
    }

    /** Throws when the camera cannot be opened. */
    suspend fun openPreview() = checkNotNull(own).openPreview()

    fun closePreview() {
        own?.closePreview()
    }

    /**
     * The app's photo screen takes the camera, from this room and from any joined meanwhile. Returns when it is free.
     */
    suspend fun lend() {
        lent = true
        own?.lend()
        room?.let { refresh(it) }
    }

    /** Throws when the camera does not come back to a call that had it. */
    suspend fun takeBack() {
        lent = false
        try {
            own?.takeBack()
        } finally {
            room?.let { refresh(it) }
        }
    }

    /** The app makes every camera track here: one the SDK made would know nothing about the chosen background. */
    private inner class Device(private val room: Room) : OwnCamera.Device<LocalVideoTrack> {
        private val local = room.localParticipant

        override suspend fun open(front: Boolean): LocalVideoTrack {
            // Reads the stored images the first time.
            val effect = withContext(Dispatchers.IO) { CameraEffect.get(context) }
            check(room === this@RoomCameras.room)
            val track = local.createVideoTrack(
                options = LocalVideoTrackOptions(
                    position = if (front) CameraPosition.FRONT else CameraPosition.BACK,
                    captureParams = VideoCaptureParameter(1280, 720, 30),
                ),
                videoProcessor = CameraEffectProcessor(context, effect::background, ::onEffect),
            )
            try {
                track.startCapture()
            } catch (e: Exception) {
                free(track)
                throw e
            }
            return track
        }

        override suspend fun publish(track: LocalVideoTrack) {
            check(allowed(local.permissions)) { "Camera not allowed" }
            if (!isPublished(track)) {
                // A room that dropped it has stopped it too.
                track.start()
                track.startCapture()
                // Refused also when a reconnect has just published it again.
                check(local.publishVideoTrack(track) || isPublished(track)) { "Camera not published" }
            }
            check(allowed(local.permissions)) { "Camera grant changed" }
        }

        override fun unpublish(track: LocalVideoTrack) {
            // The call's own tile draws it until the next refresh.
            feeds.entries.firstOrNull { it.value === track }?.key?.let { id ->
                feeds.remove(id)
                listener.onCameraVideo(id, null)
            }
            local.unpublishTrack(track, stopOnUnpublish = false)
        }

        override fun isPublished(track: LocalVideoTrack) =
            local.getTrackPublication(Track.Source.CAMERA)?.track === track

        override fun turn(track: LocalVideoTrack, front: Boolean) =
            track.switchCamera(position = if (front) CameraPosition.FRONT else CameraPosition.BACK)

        override fun free(track: LocalVideoTrack) {
            // A room that closed by itself frees its published tracks before it says so.
            if (LiveKitInternals.isDisposed(track)) return
            unpublish(track)
            track.stop()
            track.dispose()
        }
    }

    /** Viewers must not be left with a frozen picture, and must not see the room instead. */
    private fun onEffect(event: EffectHealth.Event) {
        // Reported on the effect's own thread.
        scope.launch {
            listener.onCameraEffect(event)
            if (event != EffectHealth.Event.Failed) return@launch
            own?.goOffAir()
            room?.let { refresh(it) }
        }
    }

    fun refresh(current: Room, subscribe: Boolean = false) {
        if (room !== current) return
        val local = current.localParticipant
        val localId = local.identity?.value ?: return
        val permitted = allowed(local.permissions)
        val published = local.getTrackPublication(Track.Source.CAMERA)
        own?.roomChanged(permitted)
        val cameras = mutableListOf<String>()
        val muted = mutableListOf<String>()
        val visible = mutableMapOf<String, VideoTrack>()
        if (permitted && local.isCameraEnabled) {
            (published?.track as? VideoTrack)?.let {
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
        val next = State(generation, localId, permitted, own?.front != false, cameras, muted, current.state == Room.State.RECONNECTING,
            own?.isPaused == true)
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
