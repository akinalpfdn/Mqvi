package net.mqvi.app

import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.util.Base64
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import org.json.JSONTokener

@CapacitorPlugin(name = "AttachmentSaver")
class AttachmentSaverPlugin : Plugin() {
    // Only the Capacitor worker touches the staging file. Never accept a path from JS.
    private val directory by lazy { File(context.cacheDir, "attachment-exports") }
    private val validId = Regex("[a-f0-9]{32}")
    private val validMime = Regex("[a-zA-Z0-9.+_-]+/[a-zA-Z0-9.+_-]+")
    private var pendingPicker: String? = null

    override fun load() {
        execute { directory.listFiles()?.forEach { it.delete() } }
    }

    private fun file(id: String) = File(directory, id)

    @PluginMethod
    fun append(call: PluginCall) {
        val id = call.getString("id").orEmpty()
        val offset = call.getInt("offset") ?: -1
        if (!validId.matches(id) || offset !in 0 until MAX_BYTES) {
            call.reject("Invalid download")
            return
        }
        // Capacitor logs arguments in debug builds. Pull one bounded chunk without logging its contents.
        activity.runOnUiThread {
            bridge.webView.evaluateJavascript("window.__mqviDownload_${id}_$offset") { result ->
                execute {
                    try {
                        require(result != null && result.length in 3..700000 && result.startsWith('"') && result.endsWith('"'))
                        val bytes = Base64.decode(JSONTokener(result).nextValue() as String, Base64.NO_WRAP)
                        require(bytes.size in 1..262144 && offset + bytes.size <= MAX_BYTES)
                        directory.mkdirs()
                        val target = file(id)
                        require(target.length() == offset.toLong() && id != pendingPicker)
                        target.appendBytes(bytes)
                        call.resolve()
                    } catch (_: Exception) {
                        call.reject("Could not prepare attachment")
                    }
                }
            }
        }
    }

    @PluginMethod
    fun discard(call: PluginCall) {
        val id = call.getString("id").orEmpty()
        if (validId.matches(id) && id != pendingPicker) file(id).delete()
        call.resolve()
    }

    @PluginMethod
    fun save(call: PluginCall) {
        val id = call.getString("id").orEmpty()
        val name = call.getString("name").orEmpty()
        val size = call.getInt("size") ?: -1
        val mime = call.getString("mime")?.takeIf(validMime::matches) ?: "application/octet-stream"
        if (!validId.matches(id) || name.isBlank() || name.startsWith('.') ||
            name.any { it == '/' || it == '\\' || it.isISOControl() } ||
            size !in 1..MAX_BYTES || file(id).length() != size.toLong() || pendingPicker != null) {
            call.reject("Invalid attachment")
            return
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = mime
                putExtra(Intent.EXTRA_TITLE, name)
            }
            pendingPicker = id
            try {
                startActivityForResult(call, intent, "picked")
            } catch (_: Exception) {
                pendingPicker = null
                file(id).delete()
                call.reject("Cannot open file picker")
            }
            return
        }

        val resolver = context.contentResolver
        val source = file(id)
        var pending: Uri? = null
        try {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, mime)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = checkNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values))
            pending = uri
            copy(source, uri)
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            check(resolver.update(uri, values, null, null) == 1)
            pending = null
            call.resolve(JSObject().put("destination", "downloads"))
        } catch (_: Exception) {
            pending?.let { runCatching { resolver.delete(it, null, null) } }
            call.reject("Could not save attachment")
        } finally {
            source.delete()
        }
    }

    @ActivityCallback
    private fun picked(call: PluginCall?, result: ActivityResult) {
        execute {
            val id = pendingPicker
            pendingPicker = null
            if (call == null || id == null || id != call.getString("id")) {
                call?.reject("Download expired")
                return@execute
            }
            val source = file(id)
            try {
                if (result.resultCode != Activity.RESULT_OK) {
                    call.resolve(JSObject().put("destination", "cancelled"))
                } else {
                    val uri = checkNotNull(result.data?.data)
                    require(uri.scheme == "content")
                    copy(source, uri)
                    call.resolve(JSObject().put("destination", "picked"))
                }
            } catch (_: Exception) {
                call.reject("Could not save attachment")
            } finally {
                source.delete()
            }
        }
    }

    private fun copy(source: File, uri: Uri) {
        checkNotNull(context.contentResolver.openOutputStream(uri, "w")).use { output ->
            source.inputStream().use { input -> check(input.copyTo(output) == source.length()) }
        }
    }

    private companion object {
        const val MAX_BYTES = 100 * 1024 * 1024
    }
}
