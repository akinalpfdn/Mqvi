package net.mqvi.app.voice

/**
 * What a screen share runs on: its own start, and in a DM or group call the call's connection to the
 * room the share was granted for. A share in a channel names no room. Main thread only.
 */
internal class ShareLease<R : Any> {
    private var generation = 0
    private var room: R? = null

    /** A new share takes over; one still starting no longer holds. */
    fun begin(callRoom: R?): Int {
        room = callRoom
        return ++generation
    }

    fun holds(start: Int) = start == generation

    fun end() {
        generation++
        room = null
    }

    /** The call left [gone]; true when that ends this share. */
    fun lost(gone: R): Boolean {
        if (room !== gone) return false
        end()
        return true
    }
}
