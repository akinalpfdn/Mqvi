package net.mqvi.app.video

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Matrix
import android.net.Uri
import android.opengl.GLES20
import android.os.Build
import android.util.Pair
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.OverlaySettings
import androidx.media3.common.util.Size
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BitmapOverlay
import androidx.media3.effect.FrameDropEffect
import androidx.media3.effect.MatrixTransformation
import androidx.media3.effect.OverlayEffect
import androidx.media3.effect.TextureOverlay
import androidx.media3.transformer.AudioEncoderSettings
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.InAppMp4Muxer
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import java.io.File
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Writes a video anew: shortened, cut, turned, with pictures on it, in H.264 and AAC, which every client plays. HDR becomes
 * ordinary colours, and nothing of what the camera wrote about the place goes along. The iOS half is VideoRender.swift.
 * Main thread only; cancelling the coroutine stops it. Leaves no file when it throws.
 */
@OptIn(UnstableApi::class)
internal class VideoRender(private val context: Context) {
    private companion object {
        const val FRAMES_PER_SECOND = 30f
        const val PROGRESS_MS = 150L

        /** What one pass of the graphics chip takes. */
        const val LAYERS_AT_ONCE = 15
    }

    suspend fun run(job: VideoJob, onProgress: (Double) -> Unit) {
        val clip = MediaItem.ClippingConfiguration.Builder().setStartPositionMs(job.startMs).setEndPositionMs(job.endMs).build()
        val item = EditedMediaItem.Builder(MediaItem.Builder().setUri(job.source).setClippingConfiguration(clip).build())
            .setRemoveAudio(!job.sound)
            .setEffects(Effects(emptyList(), effects(job)))
            .build()
        val encoders = DefaultEncoderFactory.Builder(context)
            .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(job.videoBits).build())
            .setRequestedAudioEncoderSettings(AudioEncoderSettings.Builder().setBitrate(job.audioBits).build())
            .build()
        val composition = Composition.Builder(EditedMediaItemSequence.Builder(item).build())
        // Before Android 10 no phone has such videos to open.
        if (Build.VERSION.SDK_INT >= 29) composition.setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
        val transformer = builder().setVideoMimeType(MimeTypes.VIDEO_H264).setAudioMimeType(MimeTypes.AUDIO_AAC).setEncoderFactory(encoders)
        export(transformer, composition.build(), job.file, onProgress)
    }

    /** The same pictures and sound in a new file. */
    suspend fun copyWithoutPlace(source: Uri, file: File) {
        val item = EditedMediaItem.Builder(MediaItem.fromUri(source)).build()
        export(builder(), Composition.Builder(EditedMediaItemSequence.Builder(item).build()).build(), file) {}
    }

    private fun builder() = Transformer.Builder(context)
        // What the source says about itself, the place among it.
        .setMuxerFactory(InAppMp4Muxer.Factory { it.clear() })

    private suspend fun export(builder: Transformer.Builder, what: Composition, file: File, onProgress: (Double) -> Unit): Unit = coroutineScope {
        lateinit var transformer: Transformer
        val watch = launch {
            val holder = ProgressHolder()
            while (true) {
                delay(PROGRESS_MS)
                if (transformer.getProgress(holder) == Transformer.PROGRESS_STATE_AVAILABLE) onProgress(holder.progress / 100.0)
            }
        }
        try {
            suspendCancellableCoroutine<Unit> { done ->
                transformer = builder.addListener(object : Transformer.Listener {
                    override fun onCompleted(composition: Composition, result: ExportResult) {
                        if (done.isActive) done.resume(Unit)
                    }

                    override fun onError(composition: Composition, result: ExportResult, cause: ExportException) {
                        if (done.isActive) done.resumeWithException(cause)
                    }
                }).build()
                done.invokeOnCancellation { transformer.cancel() }
                transformer.start(what, file.path)
            }
        } catch (e: Exception) {
            file.delete()
            throw e
        } finally {
            watch.cancel()
        }
    }

    private fun effects(job: VideoJob): List<Effect> = buildList {
        // First: what is dropped needs no drawing.
        add(FrameDropEffect.createDefaultFrameDropEffect(FRAMES_PER_SECOND))
        add(Placed(job))
        job.layers.chunked(LAYERS_AT_ONCE).forEach { some -> add(OverlayEffect(some.map { overlay(it, job) })) }
    }

    /** Cuts, turns and scales in one go. */
    private class Placed(private val job: VideoJob) : MatrixTransformation {
        private val matrix = Matrix().apply {
            setValues(job.move.forGl(job.width, job.height, job.outWidth.toFloat(), job.outHeight.toFloat()))
        }

        override fun configure(inputWidth: Int, inputHeight: Int) = Size(job.outWidth, job.outHeight)
        override fun getMatrix(presentationTimeUs: Long) = matrix

        /** A 4K picture made four times smaller would flicker without. */
        override fun getGlTextureMinFilter(): @C.TextureMinFilter Int = GLES20.GL_LINEAR_MIPMAP_LINEAR
    }

    private fun overlay(layer: VideoLayer, job: VideoJob): TextureOverlay = when (layer) {
        is VideoLayer.Still -> BitmapOverlay.createStaticBitmapOverlay(layer.picture)
        is VideoLayer.Moving -> object : BitmapOverlay() {
            override fun getBitmap(presentationTimeUs: Long): Bitmap = layer.picture.at(presentationTimeUs)
            override fun getOverlaySettings(presentationTimeUs: Long): OverlaySettings = Place(layer, getBitmap(presentationTimeUs), job)
        }
    }

    /** Not the library's own class: that one refuses a sticker whose middle lies outside of the picture. */
    private class Place(private val layer: VideoLayer.Moving, private val picture: Bitmap, private val job: VideoJob) : OverlaySettings {
        override fun getBackgroundFrameAnchor(): Pair<Float, Float> = Pair(2 * layer.x / job.outWidth - 1, 1 - 2 * layer.y / job.outHeight)
        override fun getScale(): Pair<Float, Float> = Pair(layer.width / picture.width, layer.height / picture.height)

        /** Counted the other way round there. */
        override fun getRotationDegrees() = -layer.turn
    }
}
