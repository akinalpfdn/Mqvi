package net.mqvi.app.video

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile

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

/**
 * The frames of an animated picture in a file, one behind the other: how long it stands in milliseconds, its length, its
 * bytes. There can be hundreds, so only what is shown is read.
 */
internal class FrameFile(private val file: File) {
    private class Place(val at: Long, val length: Int)

    val delaysMs: List<Int>
    private val places: List<Place>

    init {
        val delays = mutableListOf<Int>()
        val found = mutableListOf<Place>()
        RandomAccessFile(file, "r").use {
            while (it.filePointer < it.length()) {
                delays += it.readInt()
                val length = it.readInt()
                if (length <= 0 || length > it.length() - it.filePointer) throw IOException("a frame that is cut off")
                found += Place(it.filePointer, length)
                it.seek(it.filePointer + length)
            }
        }
        if (found.isEmpty()) throw IOException("a picture without frames")
        delaysMs = delays
        places = found
    }

    fun read(index: Int): ByteArray = RandomAccessFile(file, "r").use {
        it.seek(places[index].at)
        ByteArray(places[index].length).also(it::readFully)
    }

    companion object {
        fun add(file: File, delayMs: Int, frame: ByteArray) = DataOutputStream(FileOutputStream(file, true).buffered()).use {
            it.writeInt(delayMs)
            it.writeInt(frame.size)
            it.write(frame)
        }
    }
}

/** An animated picture, of which one frame is open at a time. */
internal class MovingPicture(private val frames: FrameFile) {
    private val clock = FrameClock(frames.delaysMs)
    private var openIndex = -1
    private lateinit var open: Bitmap

    fun at(timeUs: Long): Bitmap {
        val index = clock.frameAt(timeUs)
        if (index != openIndex) {
            val packed = frames.read(index)
            open = checkNotNull(BitmapFactory.decodeByteArray(packed, 0, packed.size)) { "a frame that is no picture" }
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
