package net.mqvi.app.shot

import android.app.Activity
import android.graphics.BitmapFactory
import android.graphics.Color
import android.media.MediaMetadataRetriever
import android.view.OrientationEventListener
import android.view.Surface
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.camera.core.AspectRatio
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.MirrorMode
import androidx.camera.core.Preview
import androidx.camera.core.UseCaseGroup
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.video.FallbackStrategy
import androidx.camera.video.FileOutputOptions
import androidx.camera.video.Quality
import androidx.camera.video.QualitySelector
import androidx.camera.video.Recorder
import androidx.camera.video.VideoCapture
import androidx.camera.video.VideoRecordEvent
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.exifinterface.media.ExifInterface
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.Observer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal enum class Flash { OFF, AUTO, ON }

/** [lit]: the camera has a light. A front one without uses the screen, which CameraX refuses for any other. */
internal fun photoFlash(flash: Flash, front: Boolean, lit: Boolean) = when {
    flash == Flash.ON && lit -> ImageCapture.FLASH_MODE_ON
    flash == Flash.ON && front -> ImageCapture.FLASH_MODE_SCREEN
    flash == Flash.AUTO && lit -> ImageCapture.FLASH_MODE_AUTO
    else -> ImageCapture.FLASH_MODE_OFF
}

/**
 * The phone's camera through CameraX, its picture under the page: the page is see-through while the photo screen is open
 * and draws the controls over it.
 *
 * What the picture shows is what is shot: preview, photo and video are cut to the page's box. Main thread only.
 */
internal class CameraXDevice(
    private val activity: Activity,
    private val webView: WebView,
    private val events: Events,
) : ShotCamera.Device<CameraXDevice.Session> {
    interface Events {
        /** How the phone is held, in degrees clockwise from upright. The page is locked to portrait and turns its icons. */
        fun onTilt(degrees: Int)
        fun onRecording(elapsedMs: Long)

        /** Another app or the system has the camera (true), or it is back (false). CameraX waits for it by itself. */
        fun onBlocked(blocked: Boolean)
    }

    class Session(val owner: Owner) {
        lateinit var provider: ProcessCameraProvider
        lateinit var camera: Camera
        lateinit var photo: ImageCapture
        lateinit var video: VideoCapture<Recorder>
        lateinit var preview: Preview
        var front = false
        var recording = false
        var state: Observer<CameraState>? = null
    }

    /** Alive from open to free, whatever the activity does: ShotCamera decides when the camera goes. */
    class Owner : LifecycleOwner {
        private val registry = LifecycleRegistry(this)
        override val lifecycle: Lifecycle get() = registry

        fun move(state: Lifecycle.State) {
            registry.currentState = state
        }
    }

    companion object {
        /** 1080p that still looks sharp: a hundred seconds in 100 MB. */
        private const val VIDEO_BITS = 8_000_000
        private const val JPEG_QUALITY = 92
        private const val OPEN_TIMEOUT_MS = 6_000L
        private const val PHOTO_TIMEOUT_MS = 15_000L
        private const val FOCUS_SECONDS = 4L

        fun folder(activity: Activity) = File(activity.cacheDir, "shots")
    }

    var flash = Flash.OFF
        set(value) {
            field = value
            current?.let(::applyFlash)
        }

    private val main = ContextCompat.getMainExecutor(activity)
    private var backdrop: FrameLayout? = null
    private var view: PreviewView? = null
    private var box: PageBox? = null
    private var current: Session? = null
    private var rotation = Surface.ROTATION_0

    private val tilt = object : OrientationEventListener(activity) {
        override fun onOrientationChanged(degrees: Int) {
            if (degrees == ORIENTATION_UNKNOWN) return
            val next = when (degrees) {
                in 45..134 -> Surface.ROTATION_270
                in 135..224 -> Surface.ROTATION_180
                in 225..314 -> Surface.ROTATION_90
                else -> Surface.ROTATION_0
            }
            if (next == rotation) return
            rotation = next
            current?.let(::applyRotation)
            tellTilt()
        }
    }

    private fun tellTilt() = events.onTilt((4 - rotation) % 4 * 90)

    // ─── The picture under the page ───

    /** Shows the picture's place. Black until the camera is there. */
    fun show(box: PageBox) {
        if (backdrop == null) {
            val parent = webView.parent as ViewGroup
            val preview = PreviewView(activity).apply {
                // Under a see-through page nothing is animated or clipped, so the fast way will do.
                implementationMode = PreviewView.ImplementationMode.PERFORMANCE
                scaleType = PreviewView.ScaleType.FILL_CENTER
                setScreenFlashWindow(activity.window)
            }
            val under = FrameLayout(activity).apply {
                setBackgroundColor(Color.BLACK)
                fitsSystemWindows = false
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                addView(preview, FrameLayout.LayoutParams(0, 0))
            }
            parent.addView(under, 0, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            backdrop = under
            view = preview
            webView.setBackgroundColor(Color.TRANSPARENT)
            webView.keepScreenOn = true
            tilt.enable()
        }
        // Only changes are told, and a new page begins upright.
        tellTilt()
        place(box)
    }

    /** True when the shape of the picture changed, so that it has to be cut anew. */
    fun place(next: PageBox): Boolean {
        val view = view ?: return false
        val before = box
        box = next
        view.layoutParams = FrameLayout.LayoutParams(next.width, next.height)
        view.translationX = webView.x + next.left
        view.translationY = webView.y + next.top
        return before != null && before.width * next.height != next.width * before.height
    }

    fun hide() {
        if (backdrop == null) return
        tilt.disable()
        backdrop?.let { (it.parent as? ViewGroup)?.removeView(it) }
        backdrop = null
        view = null
        box = null
        webView.keepScreenOn = false
        webView.setBackgroundColor(Color.WHITE)
    }

    // ─── Camera ───

    override suspend fun open(front: Boolean): Session {
        val session = Session(Owner().apply { move(Lifecycle.State.RESUMED) })
        try {
            session.provider = ProcessCameraProvider.awaitInstance(activity.applicationContext)
            bind(session, front)
        } catch (e: Exception) {
            free(session)
            throw e
        }
        current = session
        return session
    }

    override suspend fun turn(camera: Session, front: Boolean) = bind(camera, front)

    private suspend fun bind(session: Session, front: Boolean) {
        val picture = checkNotNull(view)
        // What is shot is cut to the view as it is laid out, and a new box is that only with the next layout. Behind the
        // screen nothing is laid out.
        withTimeout(OPEN_TIMEOUT_MS) { while (box?.isSizeOf(picture) == false) picture.awaitLayout() }
        unwatch(session)
        // The recorder stays: a recording goes on in the same file when the camera under it is changed.
        if (session.state == null) create(session)
        session.provider.unbindAll()
        // The screen as a flash is for front cameras only: any other refuses to be opened with it.
        session.photo.flashMode = ImageCapture.FLASH_MODE_OFF
        val selector = if (front) CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
        val group = UseCaseGroup.Builder()
            .addUseCase(session.preview).addUseCase(session.photo).addUseCase(session.video)
            .setViewPort(checkNotNull(picture.viewPort))
            .build()
        session.camera = session.provider.bindToLifecycle(session.owner, selector, group)
        session.front = front
        session.preview.surfaceProvider = picture.surfaceProvider
        session.photo.screenFlash = picture.screenFlash
        applyRotation(session)
        applyFlash(session)
        withTimeout(OPEN_TIMEOUT_MS) { watch(session).await() }
    }

    private fun create(session: Session) {
        val tall = ResolutionSelector.Builder()
            .setAspectRatioStrategy(AspectRatioStrategy(AspectRatio.RATIO_16_9, AspectRatioStrategy.FALLBACK_RULE_AUTO)).build()
        session.preview = Preview.Builder().setResolutionSelector(tall).build()
        // The largest the sensor gives, cut to the box.
        session.photo = ImageCapture.Builder().setJpegQuality(JPEG_QUALITY).build()
        val recorder = Recorder.Builder()
            .setQualitySelector(QualitySelector.fromOrderedList(listOf(Quality.FHD, Quality.HD, Quality.SD),
                FallbackStrategy.higherQualityOrLowerThan(Quality.SD)))
            .setTargetVideoEncodingBitRate(VIDEO_BITS)
            .build()
        session.video = VideoCapture.Builder(recorder).setMirrorMode(MirrorMode.MIRROR_MODE_ON_FRONT_ONLY).build()
    }

    /** Completes when the camera runs for the first time. Afterwards it says when somebody else has it. */
    private fun watch(session: Session): CompletableDeferred<Unit> {
        val opened = CompletableDeferred<Unit>()
        var blocked = false
        val observer = Observer<CameraState> { state ->
            val error = state.error
            when {
                state.type == CameraState.Type.OPEN && error == null -> {
                    if (blocked) events.onBlocked(false)
                    blocked = false
                    opened.complete(Unit)
                }
                error == null -> Unit
                !opened.isCompleted && error.type == CameraState.ErrorType.CRITICAL ->
                    opened.completeExceptionally(IOException("Camera error ${error.code}", error.cause))
                opened.isCompleted && !blocked -> {
                    blocked = true
                    events.onBlocked(true)
                }
            }
        }
        session.state = observer
        session.camera.cameraInfo.cameraState.observe(session.owner, observer)
        return opened
    }

    private fun unwatch(session: Session) {
        session.state?.let { session.camera.cameraInfo.cameraState.removeObserver(it) }
    }

    override fun free(camera: Session) {
        if (current === camera) current = null
        unwatch(camera)
        camera.owner.move(Lifecycle.State.DESTROYED)
    }

    override fun lens(camera: Session): Lens {
        val zoom = camera.camera.cameraInfo.zoomState.value
        return Lens(
            front = camera.front,
            canTurn = camera.provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) &&
                camera.provider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA),
            // Without a light of its own the front camera uses the screen's.
            hasFlash = camera.front || camera.camera.cameraInfo.hasFlashUnit(),
            minZoom = zoom?.minZoomRatio ?: 1f,
            maxZoom = zoom?.maxZoomRatio ?: 1f,
        )
    }

    private fun applyRotation(session: Session) {
        session.photo.targetRotation = rotation
        session.video.targetRotation = rotation
    }

    private fun applyFlash(session: Session) {
        val lit = session.camera.cameraInfo.hasFlashUnit()
        session.photo.flashMode = photoFlash(flash, session.front, lit)
        if (lit) session.camera.cameraControl.enableTorch(session.recording && flash == Flash.ON)
    }

    fun zoom(ratio: Float) {
        val session = current ?: return
        val range = session.camera.cameraInfo.zoomState.value ?: return
        session.camera.cameraControl.setZoomRatio(ratio.coerceIn(range.minZoomRatio, range.maxZoomRatio))
    }

    /** At a point of the web view, in pixels. */
    fun focus(x: Float, y: Float) {
        val session = current ?: return
        val box = box ?: return
        val point = checkNotNull(view).meteringPointFactory.createPoint(x - box.left, y - box.top)
        session.camera.cameraControl.startFocusAndMetering(
            FocusMeteringAction.Builder(point).setAutoCancelDuration(FOCUS_SECONDS, TimeUnit.SECONDS).build())
    }

    // ─── Files ───

    private fun file(kind: String) = File(folder(activity).apply { mkdirs() }, "${UUID.randomUUID()}.$kind")

    override suspend fun take(camera: Session): Shot {
        val file = file("jpg")
        try {
            withTimeout(PHOTO_TIMEOUT_MS) {
                suspendCancellableCoroutine { done ->
                    val options = ImageCapture.OutputFileOptions.Builder(file)
                        // As the picture showed it.
                        .setMetadata(ImageCapture.Metadata().apply { isReversedHorizontal = camera.front }).build()
                    camera.photo.takePicture(options, main, object : ImageCapture.OnImageSavedCallback {
                        override fun onImageSaved(result: ImageCapture.OutputFileResults) {
                            if (done.isActive) done.resume(Unit) else file.delete()
                        }

                        override fun onError(e: ImageCaptureException) {
                            if (done.isActive) done.resumeWithException(e)
                        }
                    })
                }
            }
            return withContext(Dispatchers.IO) { photo(file) }
        } catch (e: Exception) {
            file.delete()
            throw e
        }
    }

    private fun photo(file: File): Shot {
        val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, size)
        if (size.outWidth <= 0) throw IOException("Unreadable photo")
        val turned = ExifInterface(file).rotationDegrees % 180 != 0
        return if (turned) Shot(file, size.outHeight, size.outWidth) else Shot(file, size.outWidth, size.outHeight)
    }

    override fun record(camera: Session, sound: Boolean, maxBytes: Long, ended: (Shot?, Ending) -> Unit): ShotCamera.Recording {
        val file = file("mp4")
        val options = FileOutputOptions.Builder(file).setFileSizeLimit(maxBytes).build()
        val pending = camera.video.output.prepareRecording(activity, options).asPersistentRecording()
        if (sound) pending.withAudioEnabled()
        var asked = false
        val recording = pending.start(main) { event ->
            when (event) {
                is VideoRecordEvent.Status -> events.onRecording(TimeUnit.NANOSECONDS.toMillis(event.recordingStats.recordedDurationNanos))
                is VideoRecordEvent.Finalize -> {
                    camera.recording = false
                    if (current === camera) applyFlash(camera)
                    val shot = video(file)
                    if (shot == null) file.delete()
                    ended(shot, if (shot == null) Ending.FAILED else ending(event.error, asked))
                }
            }
        }
        camera.recording = true
        applyFlash(camera)
        return ShotCamera.Recording {
            asked = true
            recording.stop()
        }
    }

    private fun ending(error: Int, asked: Boolean) = when (error) {
        VideoRecordEvent.Finalize.ERROR_FILE_SIZE_LIMIT_REACHED -> Ending.SIZE
        VideoRecordEvent.Finalize.ERROR_INSUFFICIENT_STORAGE -> Ending.STORAGE
        else -> if (asked) Ending.ASKED else Ending.INTERRUPTED
    }

    /** Null when there is nothing in it to play, whatever the recorder said of it. */
    private fun video(file: File): Shot? {
        if (file.length() == 0L) return null
        val reader = MediaMetadataRetriever()
        return try {
            reader.setDataSource(file.path)
            fun number(key: Int) = reader.extractMetadata(key)?.toLongOrNull() ?: 0L
            val width = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH).toInt()
            val height = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT).toInt()
            val length = number(MediaMetadataRetriever.METADATA_KEY_DURATION)
            val turned = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION) % 180 != 0L
            if (width == 0 || height == 0 || length == 0L) null
            else if (turned) Shot(file, height, width, length) else Shot(file, width, height, length)
        } catch (_: RuntimeException) {
            null
        } finally {
            reader.release()
        }
    }

    override fun discard(shot: Shot) {
        shot.file.delete()
    }
}

private fun PageBox.isSizeOf(view: View) = view.width == width && view.height == height

private suspend fun View.awaitLayout() = suspendCancellableCoroutine { done ->
    val listener = object : View.OnLayoutChangeListener {
        override fun onLayoutChange(v: View, left: Int, top: Int, right: Int, bottom: Int, a: Int, b: Int, c: Int, d: Int) {
            if (right - left <= 0) return
            removeOnLayoutChangeListener(this)
            if (done.isActive) done.resume(Unit)
        }
    }
    addOnLayoutChangeListener(listener)
    done.invokeOnCancellation { removeOnLayoutChangeListener(listener) }
    requestLayout()
}
