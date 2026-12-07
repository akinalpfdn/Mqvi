package net.mqvi.app.voice

import android.content.Context
import android.graphics.Canvas
import android.graphics.Outline
import android.graphics.Path
import android.graphics.RectF
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.widget.FrameLayout
import io.livekit.android.renderer.TextureViewRenderer
import io.livekit.android.room.track.VideoTrack
import kotlin.math.roundToInt

/**
 * Watched screen shares, drawn in views over the web view at the boxes the page lays out
 * (client/src/hooks/useNativeScreenShareLayout.ts). Over, not under, as iOS's NativeCallVideo: under
 * would need every page layer above the share to be transparent. What the page draws over a share
 * is cut out of these views, so it shows through.
 *
 * TextureView, not SurfaceView: a SurfaceView is composited outside the view hierarchy, so neither
 * the holes nor the rounded corners could clip it.
 *
 * Android views and LiveKit tracks only, no Capacitor. Main thread only.
 */
class ScreenShareSurface(
    private val webView: View,
    /** Binds a renderer to the voice room's GL context; false when there is no room. */
    private val initRenderer: (TextureViewRenderer) -> Boolean,
) {

    /** A rectangle in the page's CSS px. */
    data class PageRect(val x: Float, val y: Float, val width: Float, val height: Float)

    private val context: Context = webView.context
    private val clipView = HoleClipLayout(context)
    private val shares = HashMap<String, ShareView>()
    private var attached = false

    /** A watched share's video, or null when it went away. */
    fun setVideo(userId: String, track: VideoTrack?) {
        val share = shares[userId] ?: if (track == null) return else ShareView().also {
            shares[userId] = it
            clipView.addView(it.box)
        }
        share.bind(track)
        dropIfUnused(userId, share)
    }

    /**
     * Where each share goes. [clip] bounds them like the page's `overflow: hidden`; a share missing
     * from [rects] or null there is not drawn. [holes] are cut out (the page merges overlapping ones).
     */
    fun layout(clip: PageRect?, rects: Map<String, PageRect?>, holes: List<PageRect>, cornerRadius: Float) {
        if (clip == null || clip.width <= 1 || clip.height <= 1) {
            hide()
            return
        }
        attach()
        val density = webView.resources.displayMetrics.density
        val clipLeft = clip.x * density
        val clipTop = clip.y * density
        place(clipView, webView.x + clipLeft, webView.y + clipTop, clip.width * density, clip.height * density)
        clipView.setHoles(holes.map {
            RectF(it.x * density - clipLeft, it.y * density - clipTop, (it.x + it.width) * density - clipLeft, (it.y + it.height) * density - clipTop)
        })

        for (userId in rects.keys) {
            if (userId !in shares) {
                val share = ShareView()
                shares[userId] = share
                clipView.addView(share.box)
            }
        }
        for ((userId, share) in shares.toList()) {
            val rect = rects[userId]?.takeIf { it.width > 1 && it.height > 1 }
            share.place(
                rect?.let { RectF(it.x * density - clipLeft, it.y * density - clipTop, (it.x + it.width) * density - clipLeft, (it.y + it.height) * density - clipTop) },
                cornerRadius * density,
            )
            dropIfUnused(userId, share)
        }
        clipView.visibility = View.VISIBLE
    }

    /** Hides the views but keeps the videos, so coming back needs no new subscription. */
    fun hide() {
        clipView.visibility = View.GONE
    }

    /** Lets go of every renderer and the views; the surface can be laid out again afterwards. */
    fun teardown() {
        for (share in shares.values) share.bind(null)
        shares.clear()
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

    private fun dropIfUnused(userId: String, share: ShareView) {
        if (share.isUnused) {
            clipView.removeView(share.box)
            shares.remove(userId)
        }
    }

    private inner class ShareView {
        val box = FrameLayout(context).apply {
            clipToOutline = true
            visibility = View.GONE
            passThrough()
        }
        private var track: VideoTrack? = null
        private var renderer: FittedRenderer? = null
        private var hasBox = false
        private var radius = 0f

        val isUnused: Boolean
            get() = track == null && !hasBox

        init {
            box.outlineProvider = object : ViewOutlineProvider() {
                override fun getOutline(view: View, outline: Outline) {
                    outline.setRoundRect(0, 0, view.width, view.height, radius)
                }
            }
        }

        /** A fresh renderer per track: a TextureView keeps its last frame, which the next share would show. */
        fun bind(next: VideoTrack?) {
            if (next === track) return
            val old = renderer
            if (old != null) {
                track?.removeRenderer(old)
                box.removeView(old)
                old.release()
            }
            renderer = null
            track = null
            if (next == null) return
            val view = FittedRenderer(context) { fit() }
            if (!initRenderer(view)) return
            view.passThrough()
            box.addView(view, FrameLayout.LayoutParams(0, 0))
            renderer = view
            track = next
            next.addRenderer(view)
            fit()
        }

        fun place(rect: RectF?, cornerRadius: Float) {
            hasBox = rect != null
            if (rect == null) {
                box.visibility = View.GONE
                return
            }
            radius = cornerRadius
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
        // Never takes a touch: the page under it handles every tap, as on iOS.
        isClickable = false
        isFocusable = false
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    }

    /** Draws its children with the page's overlays cut out. */
    private class HoleClipLayout(context: Context) : FrameLayout(context) {
        private val path = Path()
        private var holes: List<RectF> = emptyList()

        init {
            isClickable = false
            isFocusable = false
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }

        fun setHoles(next: List<RectF>) {
            if (next == holes) return
            holes = next
            invalidate()
        }

        override fun dispatchDraw(canvas: Canvas) {
            if (holes.isEmpty()) {
                super.dispatchDraw(canvas)
                return
            }
            path.reset()
            path.fillType = Path.FillType.EVEN_ODD
            path.addRect(0f, 0f, width.toFloat(), height.toFloat(), Path.Direction.CW)
            for (hole in holes) path.addRect(hole, Path.Direction.CW)
            val saved = canvas.save()
            canvas.clipPath(path)
            super.dispatchDraw(canvas)
            canvas.restoreToCount(saved)
        }
    }

    /** Remembers the frame size, so the box can be fitted to it. */
    private class FittedRenderer(context: Context, private val onSize: () -> Unit) : TextureViewRenderer(context) {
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
                frameWidth = width
                frameHeight = height
                onSize()
            }
        }
    }
}
