package net.mqvi.app.voice

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The user's own camera in one room: a single capture, used by the call, by the background picker's
 * preview, or by both. iOS has the same class (CallSupport/OwnCamera.swift).
 *
 * Callers only say what they want. One loop, one step at a time, brings the camera there and reads the
 * wishes again before every step, so a wish that changed meanwhile is never carried out late. What
 * the room lists as published is asked only to take something back: that list is briefly empty
 * while a room reconnects or closes.
 *
 * The app's own photo screen borrows the camera: nothing is captured while it is lent, and the wishes wait.
 *
 * This class frees what it made, once. Main thread only.
 */
internal class OwnCamera<T : Any>(
    private val scope: CoroutineScope,
    private val device: Device<T>,
    private val show: (T?) -> Unit,
    /** An open preview lost its picture without anybody asking for one just now. */
    private val previewLost: () -> Unit,
    private var lent: Boolean = false,
) {
    interface Device<T> {
        /** A capture that runs, not published. */
        suspend fun open(front: Boolean): T

        /** Sends it to the room. Also brings back one the room dropped. */
        suspend fun publish(track: T)

        /** Takes it back, if the room has it, and leaves it running. */
        fun unpublish(track: T)

        fun isPublished(track: T): Boolean
        fun turn(track: T, front: Boolean)

        /** Takes it back too. Nothing happens when the room has freed it already. */
        fun free(track: T)
    }

    var front = true
    private var onAir = false
    private var previewing = false
    private var left = false

    /** Others see this camera again once it is back. */
    val isPaused get() = lent && onAir

    private var track: T? = null
    private var published = false
    private var shown: T? = null
    private val turn = Mutex()

    private var airError: Exception? = null
    private var previewError: Exception? = null
    private var previewCallers = 0

    /** Throws when the camera cannot go on the air. Turned off meanwhile, it simply returns. */
    suspend fun goOnAir() {
        check(!left) { "Room left" }
        onAir = true
        airError = null
        // Also when it is thought to be: the room may have dropped it.
        published = false
        settle()
        airError?.let { throw it }
    }

    suspend fun goOffAir() {
        onAir = false
        settle()
    }

    suspend fun openPreview() {
        check(!left) { "Room left" }
        previewing = true
        previewError = null
        previewCallers++
        try {
            settle()
        } finally {
            previewCallers--
        }
        previewError?.let { throw it }
    }

    fun closePreview() {
        previewing = false
        present()
        scope.async { settle() }
    }

    /** Returns when the camera is free for somebody else. */
    suspend fun lend() {
        lent = true
        settle()
    }

    /** Throws when others were to see the camera and it does not open any more. */
    suspend fun takeBack() {
        lent = false
        airError = null
        settle()
        airError?.let { throw it }
    }

    /** Only while others can see it. */
    fun flip() {
        val held = checkNotNull(track.takeIf { onAir && published })
        device.turn(held, !front)
        front = !front
    }

    /** The room changed what it allows or holds. A reconnect can publish a camera again that was turned off. */
    fun roomChanged(allowed: Boolean) {
        if (!allowed) onAir = false
        val held = track ?: return
        if (!onAir && device.isPublished(held)) scope.async { settle() }
    }

    /** The room is going or gone. Whatever is still under way finds nothing left to do. */
    fun leave() {
        left = true
        onAir = false
        previewing = false
        present()
        release()
    }

    // In its own scope: a caller that gives up must not leave a step half done.
    private suspend fun settle() = scope.async { turn.withLock { while (step()) Unit } }.await()

    /** Does the next thing on the way to what is wanted. False when there is nothing left to do. */
    private suspend fun step(): Boolean {
        val held = track
        when {
            left -> return false
            held == null && !lent && (onAir || previewing) -> open()
            held == null -> return false
            lent || (!onAir && !previewing) -> release()
            !onAir && (published || device.isPublished(held)) -> {
                published = false
                device.unpublish(held)
            }
            onAir && !published -> publish(held)
            else -> {
                present()
                return false
            }
        }
        return true
    }

    private suspend fun open() {
        val made = try {
            device.open(front)
        } catch (e: Exception) {
            if (left) return
            if (onAir) airError = e
            onAir = false
            losePreview(e)
            return
        }
        if (left) device.free(made) else track = made
    }

    private suspend fun publish(held: T) {
        try {
            device.publish(held)
            if (!left) published = true
        } catch (e: Exception) {
            if (left) return
            if (onAir) airError = e
            onAir = false
            // How far it got is not known, so it is taken back either way.
            published = true
        }
    }

    private fun release() {
        val held = track ?: return
        track = null
        published = false
        // Its renderer has to let go of it first.
        present()
        device.free(held)
    }

    private fun losePreview(e: Exception) {
        if (!previewing) return
        previewing = false
        previewError = e
        if (previewCallers == 0) previewLost()
    }

    private fun present() {
        val next = track.takeIf { previewing }
        if (next === shown) return
        shown = next
        show(next)
    }
}
