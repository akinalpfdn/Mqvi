package net.mqvi.app.video

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import android.util.Log
import android.webkit.WebView
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.WebViewListener
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.UUID

/**
 * The page's side of the video editor (client/src/native/videoEdit.ts), translated and nothing more. Finished videos go into
 * the folder of the camera's shots, and to the page by their path; ShotCamera.discard takes them off the phone.
 */
@CapacitorPlugin(name = "VideoEdit")
internal class VideoEditPlugin : Plugin() {
    private companion object {
        const val JPEG_QUALITY = 80
        const val SPARE_BYTES = 50L * 1024 * 1024
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var running: Job? = null
    private val folder get() = File(activity.cacheDir, "shots")

    override fun load() {
        bridge.addWebViewListener(object : WebViewListener() {
            // The page that waits for it is gone.
            override fun onPageStarted(webView: WebView) {
                running?.cancel()
            }
        })
    }

    /** { path, frames, frameEdge, posterEdge }: its facts, small frames from all over it, and a large first one. */
    @PluginMethod
    fun probe(call: PluginCall) {
        val video = Uri.parse(call.getString("path") ?: return call.reject("path is required"))
        val count = call.getInt("frames") ?: 10
        val frameEdge = call.getInt("frameEdge") ?: 160
        val posterEdge = call.getInt("posterEdge") ?: 1280
        scope.launch {
            try {
                call.resolve(withContext(Dispatchers.IO) {
                    val facts = VideoFacts.of(context, video)
                    val frames = VideoFacts.frames(context, video, count, frameEdge, facts.durationMs)
                    val poster = VideoFacts.frames(context, video, 1, posterEdge, facts.durationMs).firstOrNull()
                    JSObject().put("width", facts.width).put("height", facts.height).put("durationMs", facts.durationMs)
                        .put("hasSound", facts.hasSound).put("isPlain", facts.isPlain)
                        .put("frames", JSONArray(frames.map(::packed))).put("poster", poster?.let(::packed))
                })
            } catch (e: Exception) {
                call.reject("The video cannot be read: ${e.message}", "failed")
            }
        }
    }

    /** The job as videoEdit.ts describes it. { path, size, mimeType }, or a rejection with cancelled, storage or failed. */
    @PluginMethod
    fun render(call: PluginCall) = make(call) { file ->
        val job = withContext(Dispatchers.Default) { job(call.data, file) }
        VideoRender(context).run(job) { notifyListeners("videoProgress", JSObject().put("part", it)) }
    }

    /** { path }: the same video without what the camera wrote about the place. */
    @PluginMethod
    fun copy(call: PluginCall) {
        val source = Uri.parse(call.getString("path") ?: return call.reject("path is required"))
        make(call) { VideoRender(context).copyWithoutPlace(source, it) }
    }

    /** { path, data, ms }: puts a frame of a moving sticker behind the others in the file, or begins one. { path } */
    @PluginMethod
    fun addFrame(call: PluginCall) {
        val data = call.getString("data") ?: return call.reject("data is required")
        val ms = call.getInt("ms") ?: return call.reject("ms is required")
        scope.launch {
            try {
                val file = withContext(Dispatchers.IO) {
                    val file = call.getString("path")?.let(::own) ?: File(folder.apply { mkdirs() }, "${UUID.randomUUID()}.frames")
                    FrameFile.add(file, ms, Base64.decode(data, Base64.DEFAULT))
                    file
                }
                call.resolve(JSObject().put("path", file.path))
            } catch (e: Exception) {
                call.reject("The frame cannot be kept: ${e.message}", if (activity.cacheDir.usableSpace < SPARE_BYTES) "storage" else "failed")
            }
        }
    }

    /** Only a file of ours is read or written on the page's word. */
    private fun own(path: String) = File(path).also {
        if (it.canonicalFile.parentFile != folder.canonicalFile) throw IOException("not a file of the editor")
    }

    @PluginMethod
    fun cancel(call: PluginCall) {
        running?.cancel()
        call.resolve()
    }

    private fun make(call: PluginCall, how: suspend (File) -> Unit) {
        val before = running
        val next = scope.launch {
            // One at a time: a phone has few encoders.
            before?.cancelAndJoin()
            val file = File(folder.apply { mkdirs() }, "${UUID.randomUUID()}.mp4")
            try {
                how(file)
                call.resolve(JSObject().put("path", file.path).put("size", file.length()).put("mimeType", "video/mp4"))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                file.delete()
                Log.w("VideoEdit", "a video could not be written", e)
                call.reject("The video cannot be written: ${e.message}", if (activity.cacheDir.usableSpace < SPARE_BYTES) "storage" else "failed")
            }
        }
        running = next
        // Here, not in it: one that is stopped before it began says so too.
        next.invokeOnCompletion { if (it is CancellationException) call.reject("Stopped", "cancelled") }
    }

    private fun job(from: JSONObject, file: File): VideoJob {
        val move = from.getJSONArray("matrix")
        fun at(index: Int) = move.getDouble(index).toFloat()
        val layers = from.getJSONArray("layers")
        return VideoJob(
            source = Uri.parse(from.getString("path")), file = file,
            startMs = from.getLong("startMs"), endMs = from.getLong("endMs"), sound = from.getBoolean("sound"),
            width = from.getDouble("sourceWidth").toFloat(), height = from.getDouble("sourceHeight").toFloat(),
            move = PixelMove(at(0), at(1), at(2), at(3), at(4), at(5)),
            outWidth = from.getInt("width"), outHeight = from.getInt("height"),
            videoBits = from.getInt("videoBits"), audioBits = from.getInt("audioBits"),
            layers = List(layers.length()) { layer(layers.getJSONObject(it)) },
        )
    }

    private fun layer(from: JSONObject): VideoLayer {
        if (!from.has("frames")) return Base64.decode(from.getString("data"), Base64.DEFAULT).let {
            VideoLayer.Still(checkNotNull(BitmapFactory.decodeByteArray(it, 0, it.size)) { "a layer that is no picture" })
        }
        fun number(key: String) = from.getDouble(key).toFloat()
        return VideoLayer.Moving(MovingPicture(FrameFile(own(from.getString("frames")))),
            number("x"), number("y"), number("width"), number("height"), Math.toDegrees(from.getDouble("turn")).toFloat())
    }

    private fun packed(frame: Bitmap): String = ByteArrayOutputStream().use {
        frame.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, it)
        Base64.encodeToString(it.toByteArray(), Base64.NO_WRAP)
    }

    override fun handleOnDestroy() {
        running?.cancel()
        super.handleOnDestroy()
    }
}
