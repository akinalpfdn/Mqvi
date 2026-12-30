package net.mqvi.app.video

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import java.io.IOException

/** What the page has to know of a video before it can be worked on. */
internal class VideoFacts(
    /** Upright. */
    val width: Int,
    val height: Int,
    val durationMs: Long,
    val hasSound: Boolean,
    /** H.264 and AAC: it plays everywhere as it is. */
    val isPlain: Boolean,
) {
    companion object {
        fun of(context: Context, video: Uri): VideoFacts {
            val kinds = MediaExtractor().run {
                try {
                    setDataSource(context, video, null)
                    (0 until trackCount).mapNotNull { getTrackFormat(it).getString(MediaFormat.KEY_MIME) }
                } finally {
                    release()
                }
            }
            val pictures = kinds.filter { it.startsWith("video/") }
            val sounds = kinds.filter { it.startsWith("audio/") }
            if (pictures.isEmpty()) throw IOException("no picture in it")
            return read(context, video) { from ->
                fun number(key: Int) = from.extractMetadata(key)?.toLongOrNull() ?: 0
                val width = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH).toInt()
                val height = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT).toInt()
                val lies = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION) % 180 != 0L
                VideoFacts(
                    if (lies) height else width, if (lies) width else height, number(MediaMetadataRetriever.METADATA_KEY_DURATION), sounds.isNotEmpty(),
                    pictures.all { it == MediaFormat.MIMETYPE_VIDEO_AVC } && sounds.all { it == MediaFormat.MIMETYPE_AUDIO_AAC },
                )
            }
        }

        /** Evenly over the whole length, no side larger than [edge]. What cannot be read is left out. */
        fun frames(context: Context, video: Uri, count: Int, edge: Int, durationMs: Long): List<Bitmap> = read(context, video) { from ->
            (0 until count).mapNotNull { index ->
                val timeUs = durationMs * 1000 * index / count
                if (Build.VERSION.SDK_INT >= 27) from.getScaledFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, edge, edge)
                else from.getFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)?.let { whole ->
                    val by = minOf(1f, edge.toFloat() / maxOf(whole.width, whole.height))
                    Bitmap.createScaledBitmap(whole, (whole.width * by).toInt().coerceAtLeast(1), (whole.height * by).toInt().coerceAtLeast(1), true)
                }
            }
        }

        private fun <T> read(context: Context, video: Uri, how: (MediaMetadataRetriever) -> T): T {
            val from = MediaMetadataRetriever()
            try {
                from.setDataSource(context, video)
                return how(from)
            } finally {
                from.release()
            }
        }
    }
}
