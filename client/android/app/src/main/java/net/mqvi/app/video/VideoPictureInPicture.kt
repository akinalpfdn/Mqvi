package net.mqvi.app.video

import android.app.PictureInPictureParams
import android.content.pm.PackageManager
import android.graphics.Rect
import android.os.Build
import android.util.Rational
import android.view.Gravity
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import androidx.annotation.RequiresApi
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.PictureInPictureModeChangedInfo
import androidx.core.util.Consumer
import androidx.core.view.OneShotPreDrawListener
import io.livekit.android.renderer.TextureViewRenderer
import livekit.org.webrtc.RendererCommon
import net.mqvi.app.R

internal data class PictureSource(
    val key: String,
    val share: Boolean,
    val feed: NativeVideoSurface.Feed,
    val width: Int,
    val height: Int,
    val area: Float,
    val bounds: Rect?,
) {
    // Android rejects ratios outside 1:2.39 .. 2.39:1. Keep the full video inside the window.
    val aspect get() = when {
        width * 100L > height * 239L -> 239 to 100
        height * 100L > width * 239L -> 100 to 239
        else -> width to height
    }

    fun matches(localId: String, current: NativeVideoSurface.Feed?, watching: Boolean): Boolean =
        key != localId && feed === current && (!share || watching)

    companion object {
        fun choose(sources: List<PictureSource>, localId: String, watching: (String) -> Boolean) =
            sources.filter { it.key != localId && (!it.share || watching(it.key)) && it.area > 0 }
                .maxWithOrNull(compareBy<PictureSource> { it.share }.thenBy { it.area }.thenBy { it.key })
    }
}

/**
 * Main thread, one per activity. Only the selected remote track gets a PiP sink.
 * The page can reflow or unmount its tiles at PiP dimensions without changing this choice.
 */
internal class VideoPictureInPicture private constructor(
    private val activity: AppCompatActivity,
    private val select: () -> PictureSource?,
    private val available: (PictureSource) -> Boolean,
    private val report: (String) -> Unit,
    private val onVisibility: (Boolean, NativeVideoSurface.Feed?) -> Unit,
) {
    private var resumed = false
    private var stopped = false
    private var nextDraw: OneShotPreDrawListener? = null
    private var selected: PictureSource? = null
    private var cover: FrameLayout? = null
    private var renderer: TextureViewRenderer? = null
    private val modeChanged = Consumer<PictureInPictureModeChangedInfo> { info ->
        if (info.isInPictureInPictureMode) show() else leave()
    }
    private val userLeaving = Runnable {
        if (Build.VERSION.SDK_INT in 26..30 && resumed && !activity.isInPictureInPictureMode) {
            val source = select()?.takeIf(available) ?: return@Runnable
            selected = source
            if (!configure(source, enter = true)) selected = null
        }
    }

    companion object {
        fun create(
            activity: AppCompatActivity,
            select: () -> PictureSource?,
            available: (PictureSource) -> Boolean,
            report: (String) -> Unit,
            onVisibility: (Boolean, NativeVideoSurface.Feed?) -> Unit,
        ): VideoPictureInPicture? {
            if (Build.VERSION.SDK_INT < 26 ||
                !activity.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) return null
            return VideoPictureInPicture(activity, select, available, report, onVisibility)
        }
    }

    init {
        activity.addOnPictureInPictureModeChangedListener(modeChanged)
        activity.addOnUserLeaveHintListener(userLeaving)
    }

    fun resume() {
        resumed = true
        stopped = false
        if (!activity.isInPictureInPictureMode) leave()
    }

    fun pause() {
        resumed = false
        updateVisibility()
    }

    fun stop() {
        stopped = true
        updateVisibility()
    }

    fun start() {
        stopped = false
        if (activity.isInPictureInPictureMode) show()
    }

    private fun updateVisibility() {
        val share = selected?.takeIf { it.share && renderer != null && !stopped }
        onVisibility(resumed && !stopped && cover == null, share?.feed)
    }

    fun videoSize(feed: NativeVideoSurface.Feed?, width: Int, height: Int) {
        val current = selected
        if (renderer != null && current != null && current.feed === feed &&
            Build.VERSION.SDK_INT >= 26 && width > 0 && height > 0) {
            // A phone can turn while its camera is pinned. Never resize for a different tile.
            val next = current.copy(width = width, height = height, bounds = null)
            if (next.aspect != current.aspect && configure(next)) selected = next
        } else refresh()
    }

    fun refresh() {
        // Invalidate immediately, before the room's GL context is released. Never replace
        // a pinned feed with another participant or a new room reusing the same user ID.
        if (selected?.let(available) == false) {
            releaseVideo()
            selected = null
            if (Build.VERSION.SDK_INT >= 31) configure(null)
            if (cover != null) dismiss()
        }
        if (!resumed || cover != null || nextDraw != null || Build.VERSION.SDK_INT < 31) return
        val root = activity.window.decorView
        nextDraw = OneShotPreDrawListener.add(root) {
            nextDraw = null
            if (!resumed || cover != null || activity.isInPictureInPictureMode) return@add
            val next = select()?.takeIf(available)
            if (next != selected) {
                selected = if (configure(next)) next else null
            }
        }
        root.invalidate()
    }

    @RequiresApi(26)
    private fun configure(source: PictureSource?, enter: Boolean = false): Boolean {
        if (activity.isFinishing || activity.isDestroyed) return false
        val builder = PictureInPictureParams.Builder()
        if (source != null) {
            val (width, height) = source.aspect
            builder.setAspectRatio(Rational(width, height))
            source.bounds?.let { builder.setSourceRectHint(it) }
        }
        if (Build.VERSION.SDK_INT >= 31) builder.setAutoEnterEnabled(source != null)
        // PiP can be disabled in Settings or blocked during a system transition.
        try {
            if (enter) return activity.enterPictureInPictureMode(builder.build()).also {
                if (!it) report("pip.start.denied")
            }
            activity.setPictureInPictureParams(builder.build())
            return true
        } catch (error: RuntimeException) {
            if (error !is IllegalStateException && error !is SecurityException && error !is IllegalArgumentException) throw error
            if (source != null) report(when {
                !enter -> "pip.configure.failed"
                error is SecurityException -> "pip.start.denied"
                else -> "pip.start.failed"
            })
            return false
        }
    }

    private fun show() {
        if (cover != null) {
            updateVisibility()
            return
        }
        // Cover the entire WebView, even if the call ended during the transition.
        val frame = FrameLayout(activity).apply { setBackgroundResource(R.color.splash_background) }
        cover = frame
        activity.addContentView(frame, ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        val source = selected?.takeIf(available) ?: return dismiss()
        val video = TextureViewRenderer(activity)
        if (!source.feed.prepare(video)) {
            report("pip.renderer.unavailable")
            video.release()
            return dismiss()
        }
        video.setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FIT)
        frame.addView(video, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER))
        renderer = video
        source.feed.attach(video)
        updateVisibility()
    }

    private fun dismiss() {
        updateVisibility()
        // Keep the task and its call service alive. If the system refuses to move it,
        // leave the opaque cover up until the user expands the window.
        if (activity.isInPictureInPictureMode && !activity.isFinishing) activity.moveTaskToBack(true)
    }

    private fun releaseVideo() {
        val video = renderer ?: return
        renderer = null
        selected?.feed?.detach?.invoke(video)
        cover?.removeView(video)
        video.release()
    }

    private fun leave() {
        releaseVideo()
        cover?.let { (it.parent as? ViewGroup)?.removeView(it) }
        cover = null
        updateVisibility()
        refresh()
    }

    fun destroy() {
        activity.removeOnPictureInPictureModeChangedListener(modeChanged)
        activity.removeOnUserLeaveHintListener(userLeaving)
        nextDraw?.removeListener()
        nextDraw = null
        resumed = false
        leave()
        selected = null
    }
}
