package net.mqvi.app.voice

import android.content.Context
import android.os.SystemClock
import android.view.Gravity
import android.view.ViewGroup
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
        val logo = frames(context)?.let { CallLogoSurface(context, it, startedAt) }
            ?: ImageView(context).apply { setImageResource(R.mipmap.ic_launcher_foreground) }
        addView(logo, LayoutParams(size, size, Gravity.CENTER))
        // The mic may already be live while the page is loading. Keep hang-up available.
        if (endCall != null) {
            val buttonSize = (52 * metrics.density).toInt()
            addView(ImageView(context).apply {
                setImageResource(R.drawable.mqvi_ic_call_decline)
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
}
