package net.mqvi.app.shot

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.net.Uri
import android.os.Build
import androidx.exifinterface.media.ExifInterface
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlin.math.sqrt

/** Makes a JPEG of a picture that the web view cannot open, HEIC above all. Upright, and nothing but the picture. */
internal object PictureJpeg {
    private const val QUALITY = 95

    /** [path] is a content address or a file. Leaves no file when it throws. */
    fun write(context: Context, path: String, folder: File, maxPixels: Int): File {
        val source = Uri.parse(path).let { if (it.scheme == null) Uri.fromFile(File(path)) else it }
        val picture = try {
            if (Build.VERSION.SDK_INT >= 28) decode(context, source, maxPixels) else decodeOlder(context, source, maxPixels)
        } catch (e: OutOfMemoryError) {
            throw IOException("the picture is too large for this phone", e)
        }
        val file = File(folder.apply { mkdirs() }, "${UUID.randomUUID()}.jpg")
        try {
            file.outputStream().use { if (!picture.compress(Bitmap.CompressFormat.JPEG, QUALITY, it)) throw IOException("not written") }
            return file
        } catch (e: Exception) {
            file.delete()
            throw e
        } finally {
            picture.recycle()
        }
    }

    /** How much smaller each side has to be. */
    fun scaleFor(width: Int, height: Int, maxPixels: Int): Double = minOf(1.0, sqrt(maxPixels / (width.toDouble() * height)))

    private fun decode(context: Context, source: Uri, maxPixels: Int): Bitmap =
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, source)) { decoder, info, _ ->
            // A picture on the graphics chip cannot be written.
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
            val scale = scaleFor(info.size.width, info.size.height, maxPixels)
            if (scale < 1) decoder.setTargetSize((info.size.width * scale).toInt(), (info.size.height * scale).toInt())
        }

    private fun decodeOlder(context: Context, source: Uri, maxPixels: Int): Bitmap {
        fun open() = context.contentResolver.openInputStream(source) ?: throw IOException("nothing there")
        val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        open().use { BitmapFactory.decodeStream(it, null, size) }
        if (size.outWidth <= 0 || size.outHeight <= 0) throw IOException("not a picture")
        val options = BitmapFactory.Options().apply {
            inSampleSize = 1
            while (size.outWidth.toLong() * size.outHeight / (inSampleSize * inSampleSize) > maxPixels) inSampleSize *= 2
        }
        val picture = open().use { BitmapFactory.decodeStream(it, null, options) } ?: throw IOException("not decoded")
        val turned = open().use { ExifInterface(it) }
        if (turned.rotationDegrees == 0 && !turned.isFlipped) return picture
        val upright = Matrix().apply {
            if (turned.isFlipped) postScale(-1f, 1f)
            postRotate(turned.rotationDegrees.toFloat())
        }
        return Bitmap.createBitmap(picture, 0, 0, picture.width, picture.height, upright, true)
    }
}
