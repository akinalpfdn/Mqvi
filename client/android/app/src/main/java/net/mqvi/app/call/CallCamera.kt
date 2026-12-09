package net.mqvi.app.call

import android.content.Context
import livekit.org.webrtc.Camera2Enumerator
import livekit.org.webrtc.CameraVideoCapturer
import livekit.org.webrtc.EglBase
import livekit.org.webrtc.SurfaceTextureHelper
import livekit.org.webrtc.VideoSource

/**
 * The call's camera. Requests set what the call wants; [reconcile] gets there with one start or
 * stop in flight, and Android takes the camera from a backgrounded app, so the picture is owed
 * until the app comes forward again (as NativeCallCamera on iOS). Main thread only; the capturer's
 * callbacks are handed back through [post].
 */
class CallCamera(
    context: Context,
    eglBase: EglBase,
    private val source: VideoSource,
    private val post: (() -> Unit) -> Unit,
    /** The camera failed to start; the call has to stop claiming a picture. */
    private val onStartFailed: () -> Unit,
) {
    enum class Facing { FRONT, BACK }

    var facing = Facing.FRONT
        private set

    private val appContext = context.applicationContext
    private val enumerator = Camera2Enumerator(appContext)
    private val helper = SurfaceTextureHelper.create("CallCamera", eglBase.eglBaseContext)
    private var capturer: CameraVideoCapturer? = null
    private var capturerFacing: Facing? = null
    private var running = false
    private var wanted = false
    private var suspended = false
    private var released = false

    fun start() {
        wanted = true
        reconcile()
    }

    fun stop() {
        wanted = false
        reconcile()
    }

    fun setEnabled(enabled: Boolean) = if (enabled) start() else stop()

    /** The app went to the background (Android revokes the camera there) or came back. */
    fun setSuspended(isSuspended: Boolean) {
        suspended = isSuspended
        reconcile()
    }

    /** Where it ended up; a single-camera device stays put. */
    fun flip(completion: (Facing) -> Unit) {
        val next = if (facing == Facing.FRONT) Facing.BACK else Facing.FRONT
        if (deviceFor(next) == null) {
            completion(facing)
            return
        }
        val current = capturer
        if (current == null || !running) {
            facing = next
            completion(facing)
            return
        }
        current.switchCamera(object : CameraVideoCapturer.CameraSwitchHandler {
            override fun onCameraSwitchDone(isFrontCamera: Boolean) = post {
                facing = if (isFrontCamera) Facing.FRONT else Facing.BACK
                capturerFacing = facing
                completion(facing)
            }

            override fun onCameraSwitchError(error: String) = post { completion(facing) }
        }, deviceFor(next))
    }

    fun release() {
        if (released) return
        released = true
        wanted = false
        val current = capturer
        capturer = null
        if (current != null) {
            if (running) current.stopCapture()
            current.dispose()
        }
        running = false
        helper.dispose()
    }

    private fun reconcile() {
        if (released) return
        val target = wanted && !suspended
        if (target == running) return
        if (!target) {
            // Blocks until the camera thread has stopped, so a start that follows finds it free.
            capturer?.stopCapture()
            running = false
            return
        }
        val name = deviceFor(facing) ?: return onStartFailed()
        val current = capturer?.takeIf { capturerFacing == facing } ?: run {
            capturer?.dispose()
            enumerator.createCapturer(name, events)?.also {
                it.initialize(helper, appContext, source.capturerObserver)
                capturerFacing = facing
            }
        }
        capturer = current
        if (current == null) return onStartFailed()
        // 720p: more costs battery and uplink the peer's view cannot show.
        current.startCapture(WIDTH, HEIGHT, FPS)
        running = true
    }

    private fun deviceFor(which: Facing): String? = enumerator.deviceNames.firstOrNull {
        if (which == Facing.FRONT) enumerator.isFrontFacing(it) else enumerator.isBackFacing(it)
    }

    private val events = object : CameraVideoCapturer.CameraEventsHandler {
        override fun onCameraError(error: String) = post {
            // Not retried: a broken camera would loop, and the UI now says it is off.
            if (!running || suspended) return@post
            running = false
            wanted = false
            onStartFailed()
        }

        override fun onCameraDisconnected() = Unit
        override fun onCameraFreezed(error: String) = Unit
        override fun onCameraOpening(cameraName: String) = Unit
        override fun onFirstFrameAvailable() = Unit
        override fun onCameraClosed() = Unit
    }

    private companion object {
        const val WIDTH = 1280
        const val HEIGHT = 720
        const val FPS = 30
    }
}
