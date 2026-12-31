package net.mqvi.app.shot

import android.net.Uri
import android.provider.OpenableColumns
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.WebViewListener
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.util.UUID

/**
 * The page's side of the gallery in the photo screen (client/src/native/shotGallery.ts). What the user marks is copied into
 * the folder of the camera's shots and goes to the page by its path; ShotCamera.discard takes it off the phone.
 */
@CapacitorPlugin(name = "ShotGallery")
internal class ShotGalleryPlugin : Plugin(), GalleryPicks.Listener<ShotGalleryPlugin.Picked> {
    class Picked(val file: File, val name: String, val mimeType: String)
    private class TooLarge : IOException("larger than a message takes")
    private class NoRoom : IOException("no room left on the phone")
    private companion object {
        const val SPARE_BYTES = 200L * 1024 * 1024
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var panel: Gallery? = null
    private var maxBytes = 0L
    private val picks = GalleryPicks(scope, ::read, { it.file.delete() }, this)

    override fun load() {
        bridge.addWebViewListener(object : WebViewListener() {
            // The page that asked for it is gone.
            override fun onPageStarted(webView: WebView) {
                scope.launch { hide() }
            }
        })
    }

    /** { box, maxFiles, maxBytes, photosOnly }. { shown: false } on a phone that has no such panel. */
    @PluginMethod
    fun open(call: PluginCall) {
        val box = PageBox.of(call, activity) ?: return call.reject("box is required")
        val maxFiles = call.getInt("maxFiles") ?: return call.reject("maxFiles is required")
        val limit = call.getDouble("maxBytes")?.toLong() ?: return call.reject("maxBytes is required")
        scope.launch {
            hide()
            maxBytes = limit
            val next = Gallery.create(activity, maxFiles, call.getBoolean("photosOnly") == true, events) ?: return@launch call.resolve(JSObject().put("shown", false))
            panel = next
            (bridge.webView.parent as ViewGroup).addView(next.view, FrameLayout.LayoutParams(0, 0))
            place(next.view, box)
            call.resolve(JSObject().put("shown", true).put("canGrow", true))
        }
    }

    /** { box, large } */
    @PluginMethod
    fun place(call: PluginCall) {
        val box = PageBox.of(call, activity) ?: return call.reject("box is required")
        scope.launch {
            panel?.let {
                place(it.view, box)
                it.setLarge(call.getBoolean("large") == true)
            }
            call.resolve()
        }
    }

    /** { shown }. It lies over the page, so it goes for whatever the page has to show there. */
    @PluginMethod
    fun show(call: PluginCall) {
        val shown = call.getBoolean("shown") ?: return call.reject("shown is required")
        scope.launch {
            panel?.setShown(shown)
            call.resolve()
        }
    }

    /** { id }. The page does not want it: the mark goes too. */
    @PluginMethod
    fun drop(call: PluginCall) {
        val id = call.getString("id") ?: return call.reject("id is required")
        scope.launch {
            picks.drop(id)
            panel?.unmark(Uri.parse(id))
            call.resolve()
        }
    }

    @PluginMethod
    fun close(call: PluginCall) {
        scope.launch {
            hide()
            call.resolve()
        }
    }

    private fun hide() {
        picks.clear()
        panel?.let {
            it.close()
            (it.view.parent as? ViewGroup)?.removeView(it.view)
        }
        panel = null
    }

    private fun place(view: View, box: PageBox) {
        val page = bridge.webView
        view.layoutParams = view.layoutParams.apply {
            width = box.width
            height = box.height
        }
        view.translationX = page.x + box.left
        view.translationY = page.y + box.top
    }

    private val events = object : Gallery.Events {
        override fun onMarked(uris: List<Uri>) = uris.forEach { picks.pick(it.toString()) }
        override fun onUnmarked(uris: List<Uri>) = uris.forEach { picks.unpick(it.toString()) }
        override fun onPulled() = notifyListeners("galleryPulled", JSObject())
        override fun onDone() = notifyListeners("galleryDone", JSObject())
        override fun onGone(cause: Throwable) {
            Log.w("ShotGallery", "the gallery panel is gone", cause)
            // What was marked and is here stays with the page; what is on the way has lost its permission.
            hide()
            notifyListeners("galleryGone", JSObject())
        }
    }

    private suspend fun read(id: String): Picked {
        val uri = Uri.parse(id)
        val file = File(CameraXDevice.folder(activity).apply { mkdirs() }, UUID.randomUUID().toString())
        try {
            return withContext(Dispatchers.IO) {
                val resolver = activity.contentResolver
                val kind = resolver.getType(uri) ?: "application/octet-stream"
                // The editor makes a video fit; what has to fit here is the phone.
                val isVideo = kind.startsWith("video/")
                val most = if (isVideo) activity.cacheDir.usableSpace - SPARE_BYTES else maxBytes
                fun check(size: Long) {
                    if (size > most) throw if (isVideo) NoRoom() else TooLarge()
                }
                var name = "photo"
                resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
                    if (it.moveToFirst()) {
                        it.getString(0)?.let { shown -> name = shown }
                        check(it.getLong(1))
                    }
                }
                val input = resolver.openInputStream(uri) ?: throw IOException("nothing behind the mark")
                input.use { from ->
                    file.outputStream().use { to ->
                        val part = ByteArray(256 * 1024)
                        var all = 0L
                        while (true) {
                            ensureActive()
                            val count = from.read(part)
                            if (count < 0) break
                            all += count
                            check(all)
                            to.write(part, 0, count)
                        }
                    }
                }
                Picked(file, name, kind)
            }
        } catch (e: Exception) {
            file.delete()
            throw e
        }
    }

    // ─── What is marked ───

    override fun onPicking(id: String) = notifyListeners("galleryPicking", JSObject().put("id", id))

    override fun onPicked(id: String, file: Picked) = notifyListeners("galleryPicked", JSObject().put("id", id)
        .put("path", file.file.path).put("size", file.file.length()).put("name", file.name).put("mimeType", file.mimeType))

    override fun onFailed(id: String, cause: Exception) {
        if (cause !is TooLarge) Log.w("ShotGallery", "a marked file could not be read", cause)
        notifyListeners("galleryFailed", JSObject().put("id", id).put("reason", when (cause) {
            is TooLarge -> "size"
            is NoRoom -> "storage"
            else -> "unreadable"
        }))
    }

    override fun onUnpicked(id: String) = notifyListeners("galleryUnpicked", JSObject().put("id", id))

    override fun handleOnDestroy() {
        hide()
        super.handleOnDestroy()
    }
}
