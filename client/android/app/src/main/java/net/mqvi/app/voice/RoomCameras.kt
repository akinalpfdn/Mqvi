package net.mqvi.app.voice

import android.content.Context
import io.livekit.android.room.Room
import io.livekit.android.room.participant.ParticipantPermission
import io.livekit.android.room.track.CameraPosition
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.RemoteTrackPublication
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.VideoCaptureParameter
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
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
    )

    private var room: Room? = null
    private var generation = 0
    private var hidden = emptySet<String>()
    private val feeds = mutableMapOf<String, VideoTrack>()
    private var front = true
    private var operations = Mutex()
    private var previewJob: Job? = null
    private var previewRequest = 0
    private val camera = RoomCameraTrack(::createCamera, ::discard)
    private val preview = CameraPreview<VideoTrack>(
        create = ::createCamera,
        start = { (it as LocalVideoTrack).startCapture() },
        discard = { discard(it as LocalVideoTrack) },
        show = listener::onPreviewVideo,
    )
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
        closePreview()
        val published = room?.localParticipant?.getTrackPublication(Track.Source.CAMERA)?.track as? LocalVideoTrack
        room = null
        feeds.keys.toList().forEach { listener.onCameraVideo(it, null) }
        // Its renderers are gone now.
        camera.leave(published)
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
                if (enabled) enable(current) else check(local.setCameraEnabled(false))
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

    /**
     * The only way this app makes a camera track. The SDK's setCameraEnabled(true) would make one of
     * its own, which knows nothing about the chosen background.
     */
    private suspend fun createCamera(): LocalVideoTrack {
        val current = checkNotNull(room)
        // Reads the stored images the first time.
        val effect = withContext(Dispatchers.IO) { CameraEffect.get(context) }
        check(current === room)
        val local = current.localParticipant
        return local.createVideoTrack(
            options = local.videoTrackCaptureDefaults.copy(),
            videoProcessor = CameraEffectProcessor(context, effect::background, ::onEffect),
        )
    }

    private suspend fun enable(current: Room) {
        val local = current.localParticipant
        preview.release()
        val publication = local.getTrackPublication(Track.Source.CAMERA)
        val existing = publication?.track as? LocalVideoTrack
        if (publication != null && existing != null) {
            publication.muted = false
            existing.startCapture()
            return
        }
        val track = camera.get()
        var published = false
        try {
            check(current === room && allowed(local.permissions))
            // A track used before was stopped when the room let go of it.
            track.start()
            track.startCapture()
            published = local.publishVideoTrack(track)
            check(published)
        } finally {
            if (!published && camera.isKept(track)) track.stop()
        }
    }

    /** For a track the room does not hold: nothing else frees its camera and memory. */
    private fun discard(track: LocalVideoTrack) {
        track.stop()
        track.dispose()
    }

    /** Viewers must not be left with a frozen picture, and must not see the room instead. */
    private fun onEffect(event: EffectHealth.Event) {
        // Reported on the effect's own thread.
        scope.launch {
            listener.onCameraEffect(event)
            if (event != EffectHealth.Event.Failed) return@launch
            val current = generation
            try {
                change(current, enabled = false, flip = false)
            } catch (_: Exception) {
                // The room is gone, and its camera with it.
            }
        }
    }

    /** Throws when the camera cannot be opened. */
    suspend fun openPreview() {
        val current = checkNotNull(room)
        previewJob?.cancel()
        val request = ++previewRequest
        operations.withLock {
            // Closed or replaced while the camera itself was changing.
            check(request == previewRequest && current === room)
            preview.open(ownCamera(current))
        }
    }

    fun closePreview() {
        previewRequest++
        previewJob?.cancel()
        previewJob = null
        preview.close()
    }

    private fun ownCamera(current: Room): VideoTrack? {
        val local = current.localParticipant
        if (!local.isCameraEnabled) return null
        return local.getTrackPublication(Track.Source.CAMERA)?.track as? VideoTrack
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
        val replacePreview = preview.follow(if (permitted) ownCamera(current) else null)
        if (replacePreview && permitted && previewJob?.isActive != true) {
            previewJob = scope.launch {
                try {
                    operations.withLock { if (current === room && ownCamera(current) == null) preview.open(null) }
                } catch (e: Exception) {
                    currentCoroutineContext().ensureActive()
                    listener.onPreviewFailed()
                }
            }
        }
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
