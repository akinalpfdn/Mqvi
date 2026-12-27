package net.mqvi.app.video

import android.content.Context
import android.graphics.Canvas
import android.graphics.Outline
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.widget.FrameLayout
import io.livekit.android.renderer.TextureViewRenderer
import livekit.org.webrtc.VideoSink
import kotlin.math.roundToInt

/**
 * Video drawn in views over the web view, at the boxes the page lays out
 * (client/src/hooks/useNativeOverlayLayout.ts): watched screen shares in native voice, and the two
 * feeds of a DM call. Over, not under, as on iOS: under would need every page layer
 * above the video to be transparent. What the page draws over a box is cut out of these views, so
 * it shows through.
 *
 * TextureView, not SurfaceView: a SurfaceView is composited outside the view hierarchy, so neither
 * the holes nor the rounded corners could clip it.
 *
 * Android views and WebRTC sinks only, no Capacitor. Main thread only.
 */
class NativeVideoSurface(private val webView: View) {

    /** A rectangle in the page's CSS px. */
    data class PageRect(val x: Float, val y: Float, val width: Float, val height: Float)

    /** A part of the page that shows through: a rectangle, or with a radius the round control in it. */
    data class PageHole(val rect: PageRect, val radius: Float)

    /** Where a feed goes and how it is drawn there. */
    data class Box(val rect: PageRect, val cornerRadius: Float = 0f, val mirrored: Boolean = false)

    /**
     * A video to draw. [id] tells feeds apart (the track); [prepare] binds a renderer to the GL
     * context the frames come from and is false when that context is gone.
     */
    class Feed(
        val id: Any,
        val attach: (VideoSink) -> Unit,
        val detach: (VideoSink) -> Unit,
        val prepare: (TextureViewRenderer) -> Boolean,
    )

    /** A feed's frame size, so the page can shape a box it has no element to measure. */
    var onVideoSize: ((key: String, width: Int, height: Int) -> Unit)? = null

    var onRenderFailure: ((String) -> Unit)? = null

    private val context: Context = webView.context
    private val clipView = HoleClipLayout(context)
    private val views = HashMap<String, FeedView>()
    private var attached = false

    /** Latest frame size per key, for a page that subscribes late. Cleared with each new feed. */
    val sizes: Map<String, Pair<Int, Int>>
        get() = views.mapNotNull { (key, view) -> view.frameSize?.let { key to it } }.toMap()

    val keys: Set<String>
        get() = views.filterValues { it.hasFeed }.keys

    internal fun feed(key: String): Feed? = views[key]?.feed

    /** Only a rendered, on-screen tile can be offered to Android. The page's merged
     * overlay holes are not reflected in getGlobalVisibleRect. */
    internal fun pictures(share: Boolean): List<PictureSource> {
        if (!clipView.isShown) return emptyList()
        val origin = IntArray(2)
        clipView.getLocationInWindow(origin)
        return views.mapNotNull { (key, view) ->
            val feed = view.feed ?: return@mapNotNull null
            val size = view.frameSize ?: return@mapNotNull null
            val bounds = Rect()
            if (!view.isPlaced || view.renderer?.getGlobalVisibleRect(bounds) != true) return@mapNotNull null
            val local = RectF(bounds).apply { offset(-origin[0].toFloat(), -origin[1].toFloat()) }
            val visible = clipView.visibleArea(local)
            if (visible <= 0 || visible < local.width() * local.height() / 2) return@mapNotNull null
            PictureSource(key, share, feed, size.first, size.second, visible, bounds)
        }
    }

    /** A feed for [key], or null when it went away. Its renderer is released at once. */
    fun setFeed(key: String, feed: Feed?) {
        val view = views[key] ?: if (feed == null) return else FeedView(key).also {
            views[key] = it
            clipView.addView(it.box)
        }
        view.bind(feed)
        dropIfUnused(key, view)
    }

    /**
     * Where each feed goes. [clip] bounds them like the page's `overflow: hidden`; a key missing
     * from [boxes] or null there is not drawn. [holes] are cut out (the page merges overlapping
     * ones). Smaller boxes are drawn over larger ones, like the picture-in-picture over the call.
     */
    fun layout(clip: PageRect?, boxes: Map<String, Box?>, holes: List<PageHole>) {
        if (clip == null || clip.width <= 1 || clip.height <= 1) {
            hide()
            return
        }
        attach()
        val density = webView.resources.displayMetrics.density
        val clipLeft = clip.x * density
        val clipTop = clip.y * density
        place(clipView, webView.x + clipLeft, webView.y + clipTop, clip.width * density, clip.height * density)
        val toLocal = { r: PageRect ->
            RectF(r.x * density - clipLeft, r.y * density - clipTop, (r.x + r.width) * density - clipLeft, (r.y + r.height) * density - clipTop)
        }
        clipView.setHoles(holes.map { Hole(toLocal(it.rect), it.radius * density) })

        for (key in boxes.keys) {
            if (key !in views) {
                val view = FeedView(key)
                views[key] = view
                clipView.addView(view.box)
            }
        }
        for ((key, view) in views.toList()) {
            val box = boxes[key]?.takeIf { it.rect.width > 1 && it.rect.height > 1 }
            view.place(box?.let { toLocal(it.rect) }, (box?.cornerRadius ?: 0f) * density, box?.mirrored ?: false)
            dropIfUnused(key, view)
        }
        views.values.filter { it.isPlaced }.sortedByDescending { it.area }.forEach { it.box.bringToFront() }
        clipView.visibility = View.VISIBLE
    }

    /** Hides the views but keeps the feeds, so coming back needs no renegotiation. */
    fun hide() {
        clipView.visibility = View.GONE
    }

    /** Lets go of every renderer and view; the surface can be laid out again afterwards. */
    fun teardown() {
        for (view in views.values) view.bind(null)
        views.clear()
        clipView.removeAllViews()
        (clipView.parent as? ViewGroup)?.removeView(clipView)
        attached = false
    }

    private fun attach() {
        if (attached) return
        val parent = webView.parent as? ViewGroup ?: return
        clipView.visibility = View.GONE
        parent.addView(clipView, parent.indexOfChild(webView) + 1, ViewGroup.LayoutParams(0, 0))
        attached = true
    }

    private fun dropIfUnused(key: String, view: FeedView) {
        if (view.isUnused) {
            clipView.removeView(view.box)
            views.remove(key)
        }
    }

    private inner class FeedView(private val key: String) {
        val box = FrameLayout(context).apply {
            clipToOutline = true
            visibility = View.GONE
            passThrough()
        }
        var feed: Feed? = null
            private set
        var renderer: FittedRenderer? = null
            private set
        private var radius = 0f
        private var mirrored = false
        var isPlaced = false
            private set

        val hasFeed: Boolean
            get() = feed != null
        val isUnused: Boolean
            get() = feed == null && !isPlaced
        val area: Int
            get() = (box.layoutParams?.width ?: 0) * (box.layoutParams?.height ?: 0)
        val frameSize: Pair<Int, Int>?
            get() = renderer?.takeIf { it.frameWidth > 0 && it.frameHeight > 0 }?.let { it.frameWidth to it.frameHeight }

        init {
            box.outlineProvider = object : ViewOutlineProvider() {
                override fun getOutline(view: View, outline: Outline) {
                    outline.setRoundRect(0, 0, view.width, view.height, radius)
                }
            }
        }

        /** A fresh renderer per feed: a TextureView keeps its last frame, which the next one would show. */
        fun bind(next: Feed?) {
            if (next?.id === feed?.id && next != null) return
            val old = renderer
            if (old != null) {
                feed?.detach?.invoke(old)
                box.removeView(old)
                old.release()
            }
            renderer = null
            feed = null
            if (next == null) return
            val view = FittedRenderer(context) { sender, width, height ->
                // The render thread may have posted this before a track replacement.
                if (sender !== renderer) return@FittedRenderer
                fit()
                onVideoSize?.invoke(key, width, height)
            }
            val prepared = next.prepare(view)
            if (!prepared) {
                onRenderFailure?.invoke("unavailable")
                return
            }
            view.passThrough()
            view.setMirror(mirrored)
            box.addView(view, FrameLayout.LayoutParams(0, 0))
            renderer = view
            feed = next
            next.attach(view)
            if (isPlaced) checkFirstFrame(view)
            fit()
        }

        private var visibilityGeneration = 0

        private fun checkFirstFrame(view: FittedRenderer) {
            val generation = visibilityGeneration
            if (view.frameWidth > 0) return
            box.postDelayed({
                if (generation == visibilityGeneration && renderer === view && isPlaced &&
                    box.isShown && box.hasWindowFocus() && view.frameWidth == 0) {
                    onRenderFailure?.invoke("no_frames")
                }
            }, 8_000L)
        }

        fun place(rect: RectF?, cornerRadius: Float, mirror: Boolean) {
            val wasPlaced = isPlaced
            isPlaced = rect != null
            if (wasPlaced != isPlaced) {
                visibilityGeneration++
                if (isPlaced) renderer?.let(::checkFirstFrame)
            }
            if (rect == null) {
                box.visibility = View.GONE
                return
            }
            radius = cornerRadius
            if (mirror != mirrored) {
                mirrored = mirror
                renderer?.setMirror(mirror)
            }
            place(box, rect.left, rect.top, rect.width(), rect.height())
            box.invalidateOutline()
            box.visibility = View.VISIBLE
            fit()
        }

        /** Contained in the box like the web's `object-fit: contain`, so nothing is cropped. */
        private fun fit() {
            val view = renderer ?: return
            val boxWidth = box.layoutParams?.width ?: 0
            val boxHeight = box.layoutParams?.height ?: 0
            if (boxWidth <= 0 || boxHeight <= 0) return
            var width = boxWidth.toFloat()
            var height = boxHeight.toFloat()
            if (view.frameWidth > 0 && view.frameHeight > 0) {
                val scale = minOf(width / view.frameWidth, height / view.frameHeight)
                width = view.frameWidth * scale
                height = view.frameHeight * scale
            }
            place(view, (boxWidth - width) / 2, (boxHeight - height) / 2, width, height)
        }
    }

    private fun place(view: View, left: Float, top: Float, width: Float, height: Float) {
        val params = view.layoutParams
        val w = width.roundToInt()
        val h = height.roundToInt()
        if (params.width != w || params.height != h) {
            params.width = w
            params.height = h
            view.layoutParams = params
        }
        // Translation over a child laid out at its parent's origin.
        view.x = left
        view.y = top
    }

    private fun View.passThrough() {
        ignoreSystemBars()
        // Never takes a touch: the page under it handles every tap, as on iOS.
        isClickable = false
        isFocusable = false
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    }

    private data class Hole(val rect: RectF, val radius: Float)

    /** Draws its children with the page's overlays cut out. */
    private class HoleClipLayout(context: Context) : FrameLayout(context) {
        private val path = Path()
        private var holes: List<Hole> = emptyList()

        init {
            ignoreSystemBars()
            isClickable = false
            isFocusable = false
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }

        fun setHoles(next: List<Hole>) {
            if (next == holes) return
            holes = next
            invalidate()
        }

        fun visibleArea(bounds: RectF): Float {
            var area = bounds.width() * bounds.height()
            for (hole in holes) {
                val overlap = RectF(bounds)
                if (overlap.intersect(hole.rect)) area -= overlap.width() * overlap.height()
            }
            return area
        }

        override fun dispatchDraw(canvas: Canvas) {
            if (holes.isEmpty()) {
                super.dispatchDraw(canvas)
                return
            }
            path.reset()
            path.fillType = Path.FillType.EVEN_ODD
            path.addRect(0f, 0f, width.toFloat(), height.toFloat(), Path.Direction.CW)
            for ((rect, radius) in holes) path.addRoundRect(rect, radius, radius, Path.Direction.CW)
            val saved = canvas.save()
            canvas.clipPath(path)
            super.dispatchDraw(canvas)
            canvas.restoreToCount(saved)
        }
    }

    /** Remembers the frame size, so the box can be fitted to it. */
    private class FittedRenderer(context: Context, private val onSize: (FittedRenderer, Int, Int) -> Unit) : TextureViewRenderer(context) {
        var frameWidth = 0
            private set
        var frameHeight = 0
            private set

        override fun onFrameResolutionChanged(videoWidth: Int, videoHeight: Int, rotation: Int) {
            super.onFrameResolutionChanged(videoWidth, videoHeight, rotation)
            val rotated = rotation == 90 || rotation == 270
            val width = if (rotated) videoHeight else videoWidth
            val height = if (rotated) videoWidth else videoHeight
            // Called on the render thread.
            post {
                if (width == frameWidth && height == frameHeight) return@post
                frameWidth = width
                frameHeight = height
                onSize(this, width, height)
            }
        }
    }

}

/**
 * The page already accounts for system bars. Inheriting fitsSystemWindows from a theme
 * would push video down by the status bar height and clip the bottom.
 */
private fun View.ignoreSystemBars() {
    fitsSystemWindows = false
    setPadding(0, 0, 0, 0)
}
