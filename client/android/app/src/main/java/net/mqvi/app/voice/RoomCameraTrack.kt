package net.mqvi.app.voice

/**
 * The one camera track this app makes for a room. The room frees a published track itself, but not
 * one it let go of: a muted camera is dropped by a full reconnect, and a revoked one is unpublished.
 * So the track is kept for the next time and freed with the room. Main thread only.
 */
internal class RoomCameraTrack<T : Any>(private val create: suspend () -> T, private val discard: (T) -> Unit) {
    private var kept: T? = null

    suspend fun get(): T = kept ?: create().also { kept = it }

    fun isKept(track: T) = kept === track

    /** The room is going. [published] is what it still holds and will free. */
    fun leave(published: T?) {
        val track = kept ?: return
        kept = null
        if (track !== published) discard(track)
    }
}
