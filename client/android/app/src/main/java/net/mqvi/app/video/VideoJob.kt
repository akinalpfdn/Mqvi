package net.mqvi.app.video

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import java.io.File

/** From the pixels of the source to those of the result, both counted from the top left: x' = ax + cy + e, y' = bx + dy + f. */
internal data class PixelMove(val a: Float, val b: Float, val c: Float, val d: Float, val e: Float, val f: Float) {
    /** The same move in OpenGL's way of counting, from -1 to 1 and upwards: nine numbers, row by row. */
    fun forGl(width: Float, height: Float, outWidth: Float, outHeight: Float) = floatArrayOf(
        a * width / outWidth, -c * height / outWidth, (a * width + c * height + 2 * e) / outWidth - 1,
        -b * width / outHeight, d * height / outHeight, 1 - (b * width + d * height + 2 * f) / outHeight,
        0f, 0f, 1f,
    )
}

/** What lies on a video, in the pixels of the finished one. */
internal sealed interface VideoLayer {
    /** As large as the video. */
    class Still(val picture: Bitmap) : VideoLayer

    /** Over and over while the video runs. [turn] is clockwise, in degrees. */
    class Moving(val picture: MovingPicture, val x: Float, val y: Float, val width: Float, val height: Float, val turn: Float) : VideoLayer
}

/** An animated picture, frame by frame. The frames stay packed: a hundred of them open would be a hundred megabytes. */
internal class MovingPicture(private val frames: List<ByteArray>, delaysMs: List<Int>) {
    private val clock = FrameClock(delaysMs)
    private var openIndex = -1
    private lateinit var open: Bitmap

    init {
        require(frames.isNotEmpty() && frames.size == delaysMs.size) { "a picture without frames" }
    }

    fun at(timeUs: Long): Bitmap {
        val index = clock.frameAt(timeUs)
        if (index != openIndex) {
            open = checkNotNull(BitmapFactory.decodeByteArray(frames[index], 0, frames[index].size)) { "a frame that is no picture" }
            openIndex = index
        }
        return open
    }
}

internal class FrameClock(delaysMs: List<Int>) {
    // Players take a frame that says less than this for one of a tenth of a second.
    private val ends = delaysMs.runningFold(0L) { end, delay -> end + (if (delay < 11) 100 else delay) * 1000L }.drop(1)

    fun frameAt(timeUs: Long): Int {
        val within = timeUs.coerceAtLeast(0) % ends.last()
        return ends.indexOfFirst { within < it }
    }
}

internal class VideoJob(
    val source: Uri,
    val file: File,
    /** The part that stays. */
    val startMs: Long,
    val endMs: Long,
    val sound: Boolean,
    /** Upright size of the source as the page knows it. */
    val width: Float,
    val height: Float,
    val move: PixelMove,
    val outWidth: Int,
    val outHeight: Int,
    val videoBits: Int,
    val audioBits: Int,
    val layers: List<VideoLayer>,
)
