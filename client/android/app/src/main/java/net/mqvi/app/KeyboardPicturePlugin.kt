package net.mqvi.app

import android.net.Uri
import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Hands the page the pictures a keyboard inserts: stickers, GIFs, a copied photo.
 *
 * The page says when its message field has the focus. Everywhere else the keyboard keeps saying that pictures do not go in.
 */
@CapacitorPlugin(name = "KeyboardPicture")
class KeyboardPicturePlugin : Plugin() {

    companion object {
        /** Goes to the page as text. A larger picture is one to attach from the gallery. */
        private const val MAX_BYTES = 8 * 1024 * 1024
    }

    private val worker: ExecutorService = Executors.newSingleThreadExecutor()

    override fun load() {
        (bridge.webView as? MqviWebView)?.setPictureReceiver { uri, mimeType, release -> receive(uri, mimeType, release) }
    }

    @PluginMethod
    fun accept(call: PluginCall) {
        val isOn = call.getBoolean("on") == true
        bridge.executeOnMainThread { (bridge.webView as? MqviWebView)?.setTakesPictures(isOn) }
        call.resolve()
    }

    /** `release` gives the keyboard its file back and has to run on every way out. */
    private fun receive(uri: Uri, mimeType: String, release: Runnable) {
        worker.execute {
            val event = JSObject()
            try {
                val bytes = context.contentResolver.openInputStream(uri)?.use { input ->
                    val head = ByteArray(MAX_BYTES + 1)
                    var length = 0
                    while (length < head.size) {
                        val read = input.read(head, length, head.size - length)
                        if (read < 0) break
                        length += read
                    }
                    head.copyOf(length)
                }
                when {
                    bytes == null || bytes.isEmpty() -> event.put("error", "unreadable")
                    bytes.size > MAX_BYTES -> event.put("error", "too_large")
                    else -> event.put("mimeType", mimeType).put("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
                }
            } catch (e: Exception) {
                event.put("error", "unreadable")
            } finally {
                release.run()
            }
            notifyListeners("picture", event)
        }
    }

    override fun handleOnDestroy() {
        (bridge.webView as? MqviWebView)?.setPictureReceiver(null)
        worker.shutdown()
    }
}
