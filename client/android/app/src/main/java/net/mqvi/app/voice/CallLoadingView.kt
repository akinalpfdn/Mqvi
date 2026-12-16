package net.mqvi.app.voice

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Shader
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import net.mqvi.app.R

/** The same logo and clock on both sides of the activity handoff, before React is available. */
internal class CallLoadingView(context: Context, endCall: (() -> Unit)? = null) : FrameLayout(context) {
    init {
        setBackgroundResource(R.color.splash_background)
        isClickable = true
        contentDescription = context.getString(R.string.app_name)
        val metrics = resources.displayMetrics
        val size = minOf(176 * metrics.density, minOf(metrics.widthPixels, metrics.heightPixels) * .44f).toInt()
        val logo = frames(context)?.let { Logo(context, it, startedAt) }
            ?: ImageView(context).apply { setImageResource(R.mipmap.ic_launcher_foreground) }
        addView(logo, LayoutParams(size, size, Gravity.CENTER))
        // The mic may already be live while the page is loading. Keep hang-up available.
        if (endCall != null) {
            val buttonSize = (52 * metrics.density).toInt()
            addView(ImageView(context).apply {
                setImageResource(R.drawable.ic_call_decline)
                contentDescription = context.getString(R.string.end_call)
                isFocusable = true
                setOnClickListener { endCall() }
            }, LayoutParams(buttonSize, buttonSize, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
                bottomMargin = (64 * metrics.density).toInt()
            })
        }
    }

    fun dismiss() {
        (parent as? ViewGroup)?.removeView(this)
    }

    companion object {
        private var startedAt = 0L
        fun restart() { startedAt = SystemClock.elapsedRealtime() }

        private var cached: LogoFrames? = null

        // Capacitor bundles the same Vite asset used by LoadingIndicator and index.html.
        private fun frames(context: Context): LogoFrames? = cached ?: runCatching {
            val assets = context.assets
            val file = assets.list("public/assets")?.first {
                it.startsWith("mqvi-loader-") && it.endsWith(".svg")
            } ?: return null
            assets.open("public/assets/$file").bufferedReader().use { LogoFrames(it.readText()) }
                .also { cached = it }
        }.getOrNull()
    }

    private class Logo(context: Context, val frames: LogoFrames, val startedAt: Long) : View(context) {
        private val path = Path()
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            shader = LinearGradient(40f, 120f, 470f, 400f, frames.colors, null, Shader.TileMode.CLAMP)
        }
        private val morph = PathInterpolator(.4f, 0f, .6f, 1f)
        private val pop = PathInterpolator(.42f, 0f, .58f, 1f)
        private val animator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 5000
            repeatCount = ValueAnimator.INFINITE
            interpolator = LinearInterpolator()
            addUpdateListener { invalidate() }
        }

        override fun onVisibilityAggregated(isVisible: Boolean) {
            super.onVisibilityAggregated(isVisible)
            if (isVisible && !animator.isStarted) {
                animator.currentPlayTime = (SystemClock.elapsedRealtime() - startedAt) % animator.duration
                animator.start()
            } else if (!isVisible) animator.cancel()
        }

        override fun onDraw(canvas: Canvas) {
            val time = if (animator.isStarted) animator.animatedFraction else 0f
            val i = frames.times.segment(time)
            val t = morph.getInterpolation(frames.times.progress(i, time))
            val a = frames.points[i]
            val b = frames.points[i + 1]
            fun point(n: Int) = a[n] + (b[n] - a[n]) * t
            path.rewind()
            path.moveTo(point(0), point(1))
            for (n in 2 until a.size step 2) path.lineTo(point(n), point(n + 1))
            paint.strokeWidth = frames.widths.mix(i, t)

            val beat = time * 4 % 1f
            val j = frames.beats.segment(beat)
            val u = pop.getInterpolation(frames.beats.progress(j, beat))
            canvas.translate(width / 2f, height / 2f)
            canvas.scale(width / 656f * frames.scaleX.mix(j, u), height / 656f * frames.scaleY.mix(j, u))
            canvas.translate(-256f, -256f)
            canvas.drawPath(path, paint)
        }

        private fun FloatArray.segment(time: Float) = indexOfFirst { it > time }.let { if (it < 0) size - 2 else it - 1 }
        private fun FloatArray.progress(i: Int, time: Float) = (time - this[i]) / (this[i + 1] - this[i])
        private fun FloatArray.mix(i: Int, t: Float) = this[i] + (this[i + 1] - this[i]) * t
    }
}
