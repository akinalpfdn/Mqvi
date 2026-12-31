package net.mqvi.app.shot

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.File

/** What the camera that is open can do. */
internal data class Lens(val front: Boolean, val canTurn: Boolean, val hasFlash: Boolean, val minZoom: Float, val maxZoom: Float)

/** A photo, or a video with its length. Upright size. */
internal data class Shot(val file: File, val width: Int, val height: Int, val durationMs: Long? = null)

/** Why a recording ended without being asked to. */
internal enum class Ending { ASKED, SIZE, STORAGE, INTERRUPTED, FAILED }

/**
 * The camera of the photo screen: one capture, taken from a call that has it and given back.
 *
 * As in OwnCamera, callers only say what they want. One loop, one step at a time, brings the camera there and reads the
 * wishes again before every step. A photo takes its turn between the steps, so nothing is closed or turned under it.
 *
 * What was shot is kept unless the screen was closed. The next screen gets a camera of its own, also when the last one is
 * still held: it knows nothing of that one's zoom or recording. Main thread only.
 */
internal class ShotCamera<T : Any>(
    private val scope: CoroutineScope,
    private val device: Device<T>,
    private val call: Call,
    private val listener: Listener,
) {
    interface Device<T> {
        /** Throws when the camera does not open. */
        suspend fun open(front: Boolean): T

        /** The other way, or the same way in a changed box. A recording goes on. Throws when that camera does not open. */
        suspend fun turn(camera: T, front: Boolean)
        fun free(camera: T)
        fun lens(camera: T): Lens
        suspend fun take(camera: T): Shot

        /** [ended] comes once, also for a recording that ends by itself; without a shot when nothing of it can be played. */
        fun record(camera: T, sound: Boolean, maxBytes: Long, ended: (Shot?, Ending) -> Unit): Recording
        fun discard(shot: Shot)
    }

    fun interface Recording {
        fun stop()
    }

    /** The camera of a call that is running or comes up. */
    interface Call {
        suspend fun lend()

        /** Throws when the call does not get its camera back. */
        suspend fun takeBack()
    }

    interface Listener {
        fun onReady(lens: Lens)

        /** It could not be opened, or not again. Asking once more is up to the user. */
        fun onFailed()
        fun onRecorded(shot: Shot?, ending: Ending)
    }

    private var isOpen = false

    /** Goes up when a screen closes. */
    private var screen = 0
    private var lastWish = 0
    private var visible = true
    private var front = false
    private var stale = false
    private var failed: Exception? = null

    private var held: T? = null

    /** The screen it was opened for. */
    private var heldFor = 0
    private var side = false
    private var lent = false
    private var lostCall: Exception? = null
    private var recording: Recording? = null
    private var recorded = CompletableDeferred<Unit>().apply { complete(Unit) }
    private val turn = Mutex()

    /**
     * [admit] asks whoever has to allow it, which can take as long as the user likes, and throws when they do not. [show]
     * comes after that. Throws when the camera cannot be opened, and when it is not wanted any more once it is allowed.
     * Closed while the camera opens, it simply returns.
     */
    suspend fun open(front: Boolean, admit: suspend () -> Unit = {}, show: () -> Unit = {}) {
        val wish = ++lastWish
        admit()
        check(wish == lastWish) { "Not wanted any more" }
        isOpen = true
        show()
        this.front = front
        failed = null
        settle()
        failed?.let { throw it }
    }

    /** Returns when the camera is free and the call has its own back. Throws when it did not get it. */
    suspend fun close() {
        lastWish++
        screen++
        isOpen = false
        settle()
        lostCall?.let {
            lostCall = null
            throw it
        }
    }

    /** The app went off the screen, or came back. */
    fun setVisible(visible: Boolean) {
        this.visible = visible
        if (visible) failed = null
        scope.async { settle() }
    }

    suspend fun turnTo(front: Boolean) {
        check(isOpen)
        this.front = front
        failed = null
        settle()
        failed?.let { throw it }
    }

    /** The picture's box changed shape. */
    fun reshape() {
        stale = true
        scope.async { settle() }
    }

    suspend fun take(): Shot {
        val asking = screen
        val shot = inTurn { device.take(checkNotNull(held) { "Camera not open" }) }
        if (isOpen && asking == screen) return shot
        device.discard(shot)
        error("Closed meanwhile")
    }

    suspend fun startRecording(sound: Boolean, maxBytes: Long) {
        val asking = screen
        inTurn {
            check(isOpen && visible && asking == screen)
            check(recording == null) { "Recording already" }
            val done = CompletableDeferred<Unit>()
            recorded = done
            recording = try {
                device.record(checkNotNull(held) { "Camera not open" }, sound, maxBytes) { shot, ending -> onEnded(done, shot, ending) }
            } catch (e: Exception) {
                done.complete(Unit)
                throw e
            }
        }
    }

    /** Between the steps. A failure is the caller's alone, not the scope's. */
    private suspend fun <R> inTurn(work: suspend () -> R): R =
        scope.async { turn.withLock { runCatching { work() } } }.await().getOrThrow()

    /** The recording comes to the listener. */
    fun stopRecording() {
        recording?.stop()
    }

    private fun onEnded(done: CompletableDeferred<Unit>, shot: Shot?, ending: Ending) {
        recording = null
        done.complete(Unit)
        // A box that changed while it ran could not be followed.
        if (stale) scope.async { settle() }
        if (isOpen && heldFor == screen) listener.onRecorded(shot, ending) else shot?.let(device::discard)
    }

    // In its own scope: a caller that gives up must not leave a step half done.
    private suspend fun settle() = scope.async { turn.withLock { while (step()) Unit } }.await()

    /** Does the next thing on the way to what is wanted. False when there is nothing left to do. */
    private suspend fun step(): Boolean {
        val camera = held
        val wanted = isOpen && visible
        when {
            camera == null && wanted && failed == null -> if (lent) openHeld() else borrow()
            camera == null && !isOpen && lent -> giveBack()
            camera == null -> return false
            !wanted || heldFor != screen -> release(camera)
            side != front || (stale && recording == null) -> turn(camera)
            else -> return false
        }
        return true
    }

    private suspend fun borrow() {
        lent = true
        call.lend()
    }

    private suspend fun giveBack() {
        lent = false
        try {
            call.takeBack()
        } catch (e: Exception) {
            lostCall = e
        }
    }

    private suspend fun openHeld() {
        val wish = front
        stale = false
        heldFor = screen
        try {
            held = device.open(wish)
            side = wish
            // Not for a screen that is closing, nor for the one after it.
            if (isOpen && heldFor == screen) listener.onReady(device.lens(checkNotNull(held)))
        } catch (e: Exception) {
            fail(e)
        }
    }

    private suspend fun turn(camera: T) {
        val wish = front
        stale = false
        try {
            device.turn(camera, wish)
            side = wish
            if (isOpen && heldFor == screen) listener.onReady(device.lens(camera))
        } catch (e: Exception) {
            // How far it got is not known. The next try starts from nothing, the way it last worked.
            release(camera)
            if (heldFor == screen) front = side
            fail(e)
        }
    }

    private suspend fun release(camera: T) {
        recording?.stop()
        // Its file is whole only once it says so, and it needs the camera until then.
        recorded.await()
        held = null
        device.free(camera)
    }

    private fun fail(e: Exception) {
        // The next screen has not tried yet.
        if (heldFor != screen) return
        failed = e
        if (isOpen) listener.onFailed()
    }
}
