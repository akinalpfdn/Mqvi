package net.mqvi.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.common.moduleinstall.ModuleInstall
import com.google.android.gms.common.moduleinstall.ModuleInstallRequest
import com.google.mlkit.common.MlKitException
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.segmentation.subject.SubjectSegmentation
import com.google.mlkit.vision.segmentation.subject.SubjectSegmenter
import com.google.mlkit.vision.segmentation.subject.SubjectSegmenterOptions
import java.io.ByteArrayOutputStream
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Clears everything around the subject of a picture, for making stickers.
 *
 * The Android half of SubjectCutterPlugin.swift — same plugin name, methods, shapes and codes, because one JS caller
 * (native/subjectCutter.ts) drives both. ML Kit's model is not in the app: Google Play services downloads it.
 */
@CapacitorPlugin(name = "SubjectCutter")
class SubjectCutterPlugin : Plugin() {

    private val options = SubjectSegmenterOptions.Builder().enableForegroundBitmap().build()

    /** One at a time: each holds the picture several times over in memory. */
    private val worker: ExecutorService = Executors.newSingleThreadExecutor()

    /** Made on first use, so an app that never cuts a picture never loads it. */
    private var segmenter: SubjectSegmenter? = null

    @Synchronized
    private fun client(): SubjectSegmenter =
        segmenter ?: SubjectSegmentation.getClient(options).also { segmenter = it }

    /** Asks for the model when it is missing: "downloading" until Play services has it. */
    @PluginMethod
    fun availability(call: PluginCall) {
        val services = GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context)
        if (services != ConnectionResult.SUCCESS) {
            call.resolve(JSObject().put("state", "unsupported"))
            return
        }
        val modules = ModuleInstall.getClient(context)
        modules.areModulesAvailable(client())
            .addOnSuccessListener { answer ->
                if (answer.areModulesAvailable()) {
                    call.resolve(JSObject().put("state", "ready"))
                } else {
                    modules.installModules(ModuleInstallRequest.newBuilder().addApi(client()).build())
                    call.resolve(JSObject().put("state", "downloading"))
                }
            }
            .addOnFailureListener { call.resolve(JSObject().put("state", "unsupported")) }
    }

    /** Base64 of an upright picture in, base64 PNG of the same size out. */
    @PluginMethod
    fun cut(call: PluginCall) {
        val encoded = call.getString("image")
        if (encoded.isNullOrEmpty()) {
            call.reject("image is required", "failed")
            return
        }
        worker.execute {
            guarded(call) {
                val bytes = Base64.decode(encoded, Base64.DEFAULT)
                val picture = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                if (picture == null) {
                    call.reject("image could not be decoded", "failed")
                } else {
                    segment(picture, call)
                }
            }
        }
    }

    private fun segment(picture: Bitmap, call: PluginCall) {
        client().process(InputImage.fromBitmap(picture, 0))
            .addOnSuccessListener(worker) { result ->
                guarded(call) {
                    val subject = result.foregroundBitmap
                    if (subject == null) {
                        call.reject("no subject", "none")
                    } else {
                        val png = ByteArrayOutputStream()
                        subject.compress(Bitmap.CompressFormat.PNG, 100, png)
                        call.resolve(JSObject().put("image", Base64.encodeToString(png.toByteArray(), Base64.NO_WRAP)))
                    }
                }
            }
            .addOnFailureListener { e ->
                // The code for a model that Play services has not finished downloading.
                val isWaiting = e is MlKitException && e.errorCode == MlKitException.UNAVAILABLE
                call.reject("cutting failed: ${e.message}", if (isWaiting) "downloading" else "failed", e)
            }
    }

    /** Whatever goes wrong the caller gets an answer, a picture too large for what memory is left included. */
    private inline fun guarded(call: PluginCall, work: () -> Unit) {
        try {
            work()
        } catch (e: OutOfMemoryError) {
            call.reject("not enough memory", "failed")
        } catch (e: Exception) {
            call.reject("cutting failed: ${e.message}", "failed", e)
        }
    }

    override fun handleOnDestroy() {
        worker.shutdown()
        segmenter?.close()
        segmenter = null
    }
}
