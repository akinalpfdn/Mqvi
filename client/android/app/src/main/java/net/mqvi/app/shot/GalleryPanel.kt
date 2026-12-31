package net.mqvi.app.shot

import android.annotation.SuppressLint
import android.app.Activity
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.util.Log
import android.view.MotionEvent
import android.view.SurfaceView
import android.view.View
import android.widget.FrameLayout
import android.widget.photopicker.EmbeddedPhotoPickerClient
import android.widget.photopicker.EmbeddedPhotoPickerFeatureInfo
import android.widget.photopicker.EmbeddedPhotoPickerProviderFactory
import android.widget.photopicker.EmbeddedPhotoPickerSession
import androidx.annotation.RequiresExtension

/**
 * The system's own gallery in a box of ours. It draws and is touched outside of this app, which only gets what the user
 * marks: so it needs no permission. It lies over everything of the window, also over what the page draws there.
 */
@SuppressLint("ViewConstructor")
@RequiresExtension(extension = Build.VERSION_CODES.UPSIDE_DOWN_CAKE, version = 15)
internal class GalleryPanel(
    activity: Activity, private val most: Int, private val photosOnly: Boolean, private val events: Gallery.Events,
) : FrameLayout(activity), Gallery, EmbeddedPhotoPickerClient {
    private companion object {
        const val PULL_DP = 24
    }

    override val view get() = this
    private val surface = SurfaceView(activity).apply {
        setZOrderOnTop(true)
        // Nothing of ours to show before the gallery is there.
        visibility = View.INVISIBLE
    }
    private var session: EmbeddedPhotoPickerSession? = null
    private var isAsked = false
    private var isClosed = false
    private var isShown = true
    private var isLarge = false
    private var pulledFrom: Float? = null

    init {
        addView(surface, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        followPull()
    }

    /** While it is low the panel hands an upward pull to the window under it. */
    @SuppressLint("ClickableViewAccessibility")
    private fun followPull() = surface.setOnTouchListener { _, event ->
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> pulledFrom = event.rawY
            MotionEvent.ACTION_MOVE -> {
                val from = pulledFrom ?: event.rawY.also { pulledFrom = it }
                if (from - event.rawY > PULL_DP * resources.displayMetrics.density) {
                    pulledFrom = null
                    if (!isLarge) events.onPulled()
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> pulledFrom = null
        }
        true
    }

    override fun setLarge(large: Boolean) {
        if (isLarge == large) return
        isLarge = large
        session?.notifyPhotoPickerExpanded(large)
    }

    override fun setShown(shown: Boolean) {
        isShown = shown
        applyShown()
    }

    private fun applyShown() {
        val session = session ?: return
        surface.visibility = if (isShown) View.VISIBLE else View.INVISIBLE
        session.notifyVisibilityChanged(isShown)
    }

    override fun unmark(uri: Uri) {
        session?.requestRevokeUriPermission(listOf(uri))
    }

    override fun close() {
        isClosed = true
        session?.close()
        session = null
    }

    override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
        super.onSizeChanged(width, height, oldWidth, oldHeight)
        if (width <= 0 || height <= 0) return
        session?.notifyResized(width, height)
        if (!isAsked) {
            isAsked = true
            // After the layout: the surface has its token then.
            post(::open)
        }
    }

    private fun open() {
        if (isClosed) return
        try {
            @Suppress("DEPRECATION") // its successor needs API 35
            val token = checkNotNull(surface.hostToken) { "the surface has no window" }
            val look = EmbeddedPhotoPickerFeatureInfo.Builder()
                .setMimeTypes(if (photosOnly) listOf("image/*") else listOf("image/*", "video/*"))
                .setMaxSelectionLimit(most)
                .setThemeNightMode(Configuration.UI_MODE_NIGHT_YES)
                .also(::letScroll)
                .build()
            EmbeddedPhotoPickerProviderFactory.create(context)
                .openSession(token, display.displayId, width, height, look, context.mainExecutor, this)
        } catch (e: Exception) {
            events.onGone(e)
        }
    }

    /** So that the low panel scrolls too. Came with a later update than the panel: without it an upward pull makes it large. */
    private fun letScroll(look: EmbeddedPhotoPickerFeatureInfo.Builder) {
        try {
            look.javaClass.getMethod("setCollapsedModeScrollingEnabled", Boolean::class.javaPrimitiveType).invoke(look, true)
        } catch (e: ReflectiveOperationException) {
            Log.i("ShotGallery", "the low gallery does not scroll on this phone", e)
        }
    }

    override fun onConfigurationChanged(next: Configuration) {
        super.onConfigurationChanged(next)
        session?.notifyConfigurationChanged(next)
    }

    // ─── What the system says, on the main thread ───

    override fun onSessionOpened(opened: EmbeddedPhotoPickerSession) {
        if (isClosed) return opened.close()
        session = opened
        surface.setChildSurfacePackage(opened.surfacePackage)
        opened.notifyResized(width, height)
        if (isLarge) opened.notifyPhotoPickerExpanded(true)
        applyShown()
    }

    override fun onSessionError(cause: Throwable) {
        session = null
        if (!isClosed) events.onGone(cause)
    }

    override fun onUriPermissionGranted(uris: List<Uri>) {
        if (!isClosed) events.onMarked(uris)
    }

    override fun onUriPermissionRevoked(uris: List<Uri>) {
        if (!isClosed) events.onUnmarked(uris)
    }

    override fun onSelectionComplete() {
        if (!isClosed) events.onDone()
    }
}
