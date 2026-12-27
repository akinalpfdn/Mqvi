package net.mqvi.app.voice

/**
 * The user's own camera for the background picker: the published one while it is on, else a capture
 * of its own that is never published. Main thread only.
 */
internal class CameraPreview<T : Any>(
    private val create: suspend () -> T,
    private val start: (T) -> Unit,
    private val discard: (T) -> Unit,
    private val show: (T?) -> Unit,
) {
    private var isOpen = false
    private var opening = false
    private var own: T? = null

    /** Counts openings and releases, so that a capture made for a closed preview is not kept. */
    private var revision = 0

    /** Shows [published], or starts a capture when there is none. */
    suspend fun open(published: T?) {
        release()
        isOpen = true
        if (published != null) return show(published)
        val current = revision
        opening = true
        val track = try {
            create()
        } finally {
            if (current == revision) opening = false
        }
        if (current != revision || !isOpen) {
            discard(track)
            error("Preview closed")
        }
        own = track
        show(track)
        start(track)
    }

    fun close() {
        release()
        isOpen = false
        show(null)
    }

    /** Gives the camera up to the room: two captures of one camera take it from each other. */
    fun release() {
        revision++
        opening = false
        val track = own ?: return
        own = null
        show(null)
        discard(track)
    }

    /**
     * The room's camera went on or off under an open preview. True when a capture has to replace it,
     * which an opening one is already about to do.
     */
    fun follow(published: T?): Boolean {
        if (!isOpen || opening || own != null) return false
        show(published)
        return published == null
    }
}
