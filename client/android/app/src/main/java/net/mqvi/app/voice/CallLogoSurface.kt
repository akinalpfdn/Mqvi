package net.mqvi.app.voice

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Shader
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import net.mqvi.app.R

/** Only the small logo has its own surface. The page and hang-up control stay on the UI thread. */
internal class CallLogoSurface(
    context: Context,
    private val frames: LogoFrames,
    private val startedAt: Long,
) : SurfaceView(context), SurfaceHolder.Callback2 {
    private var renderer: Renderer? = null

    init {
        holder.addCallback(this)
    }

    override fun surfaceCreated(holder: SurfaceHolder) {
        renderer = Renderer(holder, frames, context.getColor(R.color.splash_background), startedAt)
    }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit

    override fun surfaceRedrawNeeded(holder: SurfaceHolder) {
        renderer?.redraw(null)
    }

    override fun surfaceRedrawNeededAsync(holder: SurfaceHolder, drawingFinished: Runnable) {
        renderer?.redraw(drawingFinished) ?: drawingFinished.run()
    }

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        renderer?.stop()
        renderer = null
    }

    private class Renderer(
        private val holder: SurfaceHolder,
        private val frames: LogoFrames,
        private val background: Int,
        startedAt: Long,
    ) {
        private val thread = HandlerThread("MqviCallLogo").apply { start() }
        private val handler = Handler(thread.looper)
        private var stopped = false
        private var lastSample = -1f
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
            addUpdateListener { render(it.animatedFraction) }
        }

        init {
            // ValueAnimator follows the Choreographer of the looper that starts it.
            handler.post {
                animator.currentPlayTime = (SystemClock.elapsedRealtime() - startedAt) % animator.duration
                animator.start()
            }
        }

        fun redraw(done: Runnable?) {
            handler.post {
                try {
                    render(animator.animatedFraction, force = true)
                } finally {
                    done?.run()
                }
            }
        }

        // Finish any current canvas post before returning the surface to Android.
        @Synchronized
        fun stop() {
            stopped = true
            handler.post { animator.cancel() }
            thread.quitSafely()
        }

        @Synchronized
        private fun render(fraction: Float, force: Boolean = false) {
            if (stopped) return
            val sample = frames.sampleTime(fraction)
            if (!force && sample == lastSample) return
            // A small opaque CPU canvas also avoids sharing the WebView's render queue.
            val canvas = holder.lockCanvas() ?: return
            try {
                canvas.drawColor(background)
                draw(canvas, sample)
                lastSample = sample
            } finally {
                holder.unlockCanvasAndPost(canvas)
            }
        }

        private fun draw(canvas: Canvas, time: Float) {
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
            canvas.translate(canvas.width / 2f, canvas.height / 2f)
            canvas.scale(canvas.width / 656f * frames.scaleX.mix(j, u), canvas.height / 656f * frames.scaleY.mix(j, u))
            canvas.translate(-256f, -256f)
            canvas.drawPath(path, paint)
        }

        private fun FloatArray.segment(time: Float) = indexOfFirst { it > time }.let { if (it < 0) size - 2 else it - 1 }
        private fun FloatArray.progress(i: Int, time: Float) = (time - this[i]) / (this[i + 1] - this[i])
        private fun FloatArray.mix(i: Int, t: Float) = this[i] + (this[i + 1] - this[i]) * t
    }
}
