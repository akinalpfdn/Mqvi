package net.mqvi.app.voice

import io.livekit.android.room.Room
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.VideoTrack

/**
 * The user's own camera for the background picker: the published one while it is on, else a capture
 * of its own that is never published. Main thread only.
 */
internal class CameraPreview(
    private val create: suspend (Room) -> LocalVideoTrack,
    private val show: (VideoTrack?) -> Unit,
) {
    private var room: Room? = null
    private var own: LocalVideoTrack? = null

    /** Counts openings and releases, so that a capture made for a closed preview is not kept. */
    private var revision = 0

    /** Shows [published], or starts a capture when there is none. */
    suspend fun open(room: Room, published: VideoTrack?) {
        release()
        this.room = room
        if (published != null) return show(published)
        val current = revision
        val track = create(room)
        if (current != revision || this.room !== room) {
            discard(track)
            error("Preview closed")
        }
        own = track
        show(track)
        track.startCapture()
    }

    fun close() {
        release()
        room = null
        show(null)
    }

    /** Gives the camera up to the room: two captures of one camera take it from each other. */
    fun release() {
        revision++
        val track = own ?: return
        own = null
        show(null)
        discard(track)
    }

    /** The room's camera went on or off under an open preview. True when a capture has to replace it. */
    fun follow(published: VideoTrack?): Boolean {
        if (room == null || own != null) return false
        show(published)
        return published == null
    }

    companion object {
        /** For a track that is not, or no longer, published: nothing else frees its camera and memory. */
        fun discard(track: LocalVideoTrack) {
            track.stop()
            track.dispose()
        }
    }
}
