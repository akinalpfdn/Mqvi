package net.mqvi.app.shot

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.Settings
import android.webkit.WebView
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.WebViewListener
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import net.mqvi.app.voice.VoiceHost
import java.io.File

/**
 * The page's side of the photo screen's camera (client/src/native/shotCamera.ts), translated and nothing more. Files go
 * to the page by their path.
 */
@CapacitorPlugin(name = "ShotCamera", permissions = [
    Permission(strings = [Manifest.permission.CAMERA], alias = "camera"),
    Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone"),
])
internal class ShotCameraPlugin : Plugin(), ShotCamera.Listener, CameraXDevice.Events {
    private companion object {
        val SYSTEM_SHOT = Regex("JPEG_\\d{8}_\\d{6}_\\d+\\.jpg")
    }

    // Never cancelled: a screen that goes away still has its camera to free and the call's to give back.
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var device: CameraXDevice
    private lateinit var camera: ShotCamera<CameraXDevice.Session>
    private val folder get() = CameraXDevice.folder(activity)
    private var shown = false
    private val answers = mutableMapOf<String, CompletableDeferred<Unit>>()

    override fun load() {
        device = CameraXDevice(activity, bridge.webView, this)
        val cameras = VoiceHost.get(context).engine.cameras
        camera = ShotCamera(scope, device, object : ShotCamera.Call {
            override suspend fun lend() = cameras.lend()
            override suspend fun takeBack() = cameras.takeBack()
        }, this)
        // Left by an app that was killed: no page knows them any more.
        folder.listFiles()?.forEach { it.delete() }
        // Where Capacitor puts what the phone's own camera app took for a page (BridgeWebChromeClient), and leaves it.
        activity.getExternalFilesDir(Environment.DIRECTORY_PICTURES)?.listFiles { file -> SYSTEM_SHOT.matches(file.name) }
            ?.forEach { it.delete() }
        bridge.addWebViewListener(object : WebViewListener() {
            // The page that asked for the camera is gone.
            override fun onPageStarted(webView: WebView) = dismiss()
        })
    }

    private fun dismiss() {
        scope.launch {
            shown = false
            // Told to nobody: the page that would say it is gone.
            runCatching { camera.close() }
            if (!shown) device.hide()
        }
    }

    /**
     * { front, flash, box }. The page begins anew with every screen, so it says all it shows. Rejects with denied, blocked
     * (only the settings help) or failed.
     */
    @PluginMethod
    fun open(call: PluginCall) {
        val box = PageBox.of(call, activity) ?: return call.reject("box is required")
        scope.launch {
            try {
                camera.open(call.getBoolean("front") == true, admit = { cameraAllowed(call) }) {
                    shown = true
                    device.flash = flashOf(call) ?: Flash.OFF
                    device.show(box)
                }
                call.resolve()
            } catch (e: Refused) {
                call.reject("Camera permission denied", e.code)
            } catch (e: Exception) {
                call.reject("Camera unavailable: ${e.message}", "failed")
            }
        }
    }

    private fun flashOf(call: PluginCall, key: String = "flash") =
        Flash.entries.firstOrNull { it.name.equals(call.getString(key), ignoreCase = true) }

    private class Refused(val code: String) : Exception()

    private suspend fun cameraAllowed(call: PluginCall) {
        if (getPermissionState("camera") == PermissionState.GRANTED) return
        val answer = CompletableDeferred<Unit>()
        answers[call.callbackId] = answer
        requestPermissionForAlias("camera", call, "cameraAnswered")
        answer.await()
        when (getPermissionState("camera")) {
            PermissionState.GRANTED -> Unit
            PermissionState.DENIED -> throw Refused("blocked")
            else -> throw Refused("denied")
        }
    }

    @PermissionCallback
    private fun cameraAnswered(call: PluginCall) {
        // None when the app was ended behind the question: the page that asked is gone too.
        answers.remove(call.callbackId)?.complete(Unit) ?: call.reject("Nobody waits for the camera", "failed")
    }

    /** { callCamera: false } when the call did not get its camera back. */
    @PluginMethod
    fun close(call: PluginCall) {
        scope.launch {
            shown = false
            val back = runCatching { camera.close() }.isSuccess
            // Opened again meanwhile, the picture stays.
            if (!shown) device.hide()
            call.resolve(JSObject().put("callCamera", back))
        }
    }

    @PluginMethod
    fun place(call: PluginCall) {
        val box = PageBox.of(call, activity) ?: return call.reject("box is required")
        scope.launch {
            if (device.place(box)) camera.reshape()
            call.resolve()
        }
    }

    @PluginMethod
    fun turn(call: PluginCall) {
        scope.launch { answer(call) { camera.turnTo(call.getBoolean("front") == true) } }
    }

    @PluginMethod
    fun take(call: PluginCall) {
        scope.launch {
            try {
                call.resolve(json(camera.take()))
            } catch (e: Exception) {
                call.reject("No photo: ${e.message}", if (isFull()) "storage" else "failed")
            }
        }
    }

    /** "granted", "denied" or "blocked". `asked` when the system's question was on the screen, over the finger on the button. */
    @PluginMethod
    fun sound(call: PluginCall) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            call.resolve(JSObject().put("state", "granted").put("asked", false))
        } else requestPermissionForAlias("microphone", call, "soundAnswered")
    }

    @PermissionCallback
    private fun soundAnswered(call: PluginCall) {
        val state = when (getPermissionState("microphone")) {
            PermissionState.GRANTED -> "granted"
            PermissionState.DENIED -> "blocked"
            else -> "denied"
        }
        call.resolve(JSObject().put("state", state).put("asked", true))
    }

    /** { maxBytes }. The end comes as shotRecorded. Rejects with busy while a call has the microphone. */
    @PluginMethod
    fun record(call: PluginCall) {
        val maxBytes = call.getDouble("maxBytes")?.toLong() ?: return call.reject("maxBytes is required")
        val sound = getPermissionState("microphone") == PermissionState.GRANTED
        scope.launch {
            if (VoiceHost.busy()) call.reject("A call has the microphone", "busy")
            else answer(call) { camera.startRecording(sound, maxBytes) }
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        scope.launch {
            camera.stopRecording()
            call.resolve()
        }
    }

    /** { mode: "off" | "auto" | "on" } */
    @PluginMethod
    fun setFlash(call: PluginCall) {
        val mode = flashOf(call, "mode") ?: return call.reject("mode is required")
        scope.launch {
            device.flash = mode
            call.resolve()
        }
    }

    @PluginMethod
    fun setZoom(call: PluginCall) {
        val ratio = call.getDouble("ratio")?.toFloat() ?: return call.reject("ratio is required")
        scope.launch {
            device.zoom(ratio)
            call.resolve()
        }
    }

    /** { x, y } in the page's CSS px. */
    @PluginMethod
    fun focus(call: PluginCall) {
        val x = call.getDouble("x") ?: return call.reject("x is required")
        val y = call.getDouble("y") ?: return call.reject("y is required")
        val density = activity.resources.displayMetrics.density
        scope.launch {
            device.focus((x * density).toFloat(), (y * density).toFloat())
            call.resolve()
        }
    }

    /** The page has read a file, or does not want it. */
    @PluginMethod
    fun discard(call: PluginCall) {
        val file = File(call.getString("path") ?: return call.reject("path is required"))
        // Only its own.
        if (file.canonicalFile.parentFile == folder.canonicalFile) file.delete()
        call.resolve()
    }

    /** { path, maxPixels }: a picture as a JPEG in a file of ours, no larger. { path, size, mimeType } */
    @PluginMethod
    fun toJpeg(call: PluginCall) {
        val path = call.getString("path") ?: return call.reject("path is required")
        val maxPixels = call.getInt("maxPixels") ?: return call.reject("maxPixels is required")
        scope.launch {
            try {
                val file = withContext(Dispatchers.IO) { PictureJpeg.write(context, path, folder, maxPixels) }
                call.resolve(JSObject().put("path", file.path).put("size", file.length()).put("mimeType", "image/jpeg"))
            } catch (e: Exception) {
                call.reject("No JPEG: ${e.message}", "failed")
            }
        }
    }

    @PluginMethod
    fun openSettings(call: PluginCall) {
        activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
        call.resolve()
    }

    private suspend fun answer(call: PluginCall, work: suspend () -> Unit) = try {
        work()
        call.resolve()
    } catch (e: Exception) {
        call.reject("Camera unavailable: ${e.message}", "failed")
    }

    private fun isFull() = activity.cacheDir.usableSpace < 10L * 1024 * 1024

    private fun json(shot: Shot) = JSObject().put("path", shot.file.path).put("size", shot.file.length())
        .put("width", shot.width).put("height", shot.height).put("durationMs", shot.durationMs)
        .put("mimeType", if (shot.durationMs == null) "image/jpeg" else "video/mp4")

    // ─── Events ───

    override fun onReady(lens: Lens) = notifyListeners("shotState", JSObject().put("state", "ready").put("front", lens.front)
        .put("canTurn", lens.canTurn).put("hasFlash", lens.hasFlash).put("minZoom", lens.minZoom).put("maxZoom", lens.maxZoom))

    override fun onFailed() = notifyListeners("shotState", JSObject().put("state", "failed"))

    override fun onBlocked(blocked: Boolean) = notifyListeners("shotState", JSObject().put("state", if (blocked) "blocked" else "free"))

    override fun onRecorded(shot: Shot?, ending: Ending) = notifyListeners("shotRecorded",
        JSObject().put("shot", shot?.let(::json)).put("ending", ending.name.lowercase()))

    override fun onTilt(degrees: Int) = notifyListeners("shotTilt", JSObject().put("degrees", degrees))

    override fun onRecording(elapsedMs: Long) = notifyListeners("shotTime", JSObject().put("ms", elapsedMs))

    // ─── The app ───

    override fun handleOnStart() {
        super.handleOnStart()
        camera.setVisible(true)
    }

    override fun handleOnStop() {
        camera.setVisible(false)
        super.handleOnStop()
    }

    override fun handleOnDestroy() {
        dismiss()
        super.handleOnDestroy()
    }
}
