package net.mqvi.app.shot

import android.app.Activity
import com.getcapacitor.PluginCall

/** A place the page keeps free for a view of ours, in pixels of the web view. */
internal data class PageBox(val left: Float, val top: Float, val width: Int, val height: Int) {
    companion object {
        /** { box: { x, y, width, height } } in the page's CSS px. Null when there is no such place. */
        fun of(call: PluginCall, activity: Activity): PageBox? {
            val box = call.getObject("box") ?: return null
            val density = activity.resources.displayMetrics.density
            fun px(key: String) = (box.optDouble(key, Double.NaN) * density).takeIf { it.isFinite() }
            val width = px("width")?.toInt() ?: return null
            val height = px("height")?.toInt() ?: return null
            if (width <= 0 || height <= 0) return null
            return PageBox(px("x")?.toFloat() ?: 0f, px("y")?.toFloat() ?: 0f, width, height)
        }
    }
}
