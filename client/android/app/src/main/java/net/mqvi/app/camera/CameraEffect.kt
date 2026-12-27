package net.mqvi.app.camera

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import android.util.Log
import java.io.File

/** What stands behind the person on camera. */
internal sealed interface CameraBackground {
    data object Blur : CameraBackground

    /** The same room drawn for both ways of holding the phone. */
    class Image(val landscape: Bitmap, val portrait: Bitmap) : CameraBackground
}

/**
 * The background the user chose for their camera. Kept on the phone, because a call answered from
 * its notification can turn the camera on before the page is there to say what was chosen.
 */
internal class CameraEffect private constructor(context: Context) {
    enum class Choice { CHOSEN, NEEDS_IMAGES, UNUSABLE }

    private val prefs = context.getSharedPreferences("camera_effect", Context.MODE_PRIVATE)
    private val folder = File(context.filesDir, "camera-background")
    private var key: String

    /** Null shows the camera as it is. A choice that cannot be read back still hides the room. */
    @Volatile
    var background: CameraBackground?
        private set

    init {
        val kind = prefs.getString(KIND, NONE)
        val stored = if (kind == IMAGE) storedImages() else null
        background = if (kind == NONE) null else stored ?: CameraBackground.Blur
        // An image that is gone is asked for again.
        key = if (kind == IMAGE && stored == null) "" else prefs.getString(KEY, NONE).orEmpty()
    }

    /** Takes effect with the next frame. An unusable choice changes nothing. Not for the main thread. */
    @Synchronized
    fun choose(key: String, kind: String, landscape: String?, portrait: String?): Choice {
        if (key == this.key) return Choice.CHOSEN
        val next = when (kind) {
            NONE -> null
            BLUR -> CameraBackground.Blur
            IMAGE -> {
                if (landscape == null || portrait == null) return Choice.NEEDS_IMAGES
                storeImages(landscape, portrait) ?: return Choice.UNUSABLE
            }
            else -> return Choice.UNUSABLE
        }
        this.key = key
        background = next
        prefs.edit().putString(KEY, key).putString(KIND, kind).apply()
        return Choice.CHOSEN
    }

    private fun storeImages(landscape: String, portrait: String): CameraBackground? = try {
        val wide = Base64.decode(landscape, Base64.DEFAULT)
        val tall = Base64.decode(portrait, Base64.DEFAULT)
        val images = read(wide, tall)
        if (images != null) {
            folder.mkdirs()
            File(folder, "landscape").writeBytes(wide)
            File(folder, "portrait").writeBytes(tall)
        }
        images
    } catch (e: Exception) {
        Log.w(TAG, "could not store the background: ${e.javaClass.simpleName}")
        null
    }

    private fun storedImages(): CameraBackground? = try {
        read(File(folder, "landscape").readBytes(), File(folder, "portrait").readBytes())
    } catch (_: Exception) {
        null
    }

    private fun read(landscape: ByteArray, portrait: ByteArray): CameraBackground? {
        val wide = BitmapFactory.decodeByteArray(landscape, 0, landscape.size) ?: return null
        val tall = BitmapFactory.decodeByteArray(portrait, 0, portrait.size) ?: return null
        return CameraBackground.Image(wide, tall)
    }

    companion object {
        private const val TAG = "CameraEffect"
        private const val KEY = "key"
        private const val KIND = "kind"
        private const val NONE = "none"
        private const val BLUR = "blur"
        private const val IMAGE = "image"

        @Volatile
        private var instance: CameraEffect? = null

        fun get(context: Context): CameraEffect = instance ?: synchronized(this) {
            instance ?: CameraEffect(context.applicationContext).also { instance = it }
        }
    }
}
