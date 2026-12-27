package net.mqvi.app.camera

import android.content.Context
import android.graphics.Matrix
import android.opengl.EGL14
import android.opengl.EGLContext
import android.opengl.GLES20
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import livekit.org.webrtc.EglBase
import livekit.org.webrtc.GlTextureFrameBuffer
import livekit.org.webrtc.TextureBufferImpl
import livekit.org.webrtc.VideoFrame
import livekit.org.webrtc.VideoProcessor
import livekit.org.webrtc.VideoSink
import livekit.org.webrtc.YuvConverter
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Puts the chosen background on one camera's frames. A frame it cannot do is dropped, never passed
 * on. Its thread and graphics memory live from the first such frame until the camera stops.
 *
 * Not LiveKit's NoDropVideoProcessor: that one sends on, in full size, the very frames WebRTC wants
 * left out, and this processor sits on every camera, with a background or without.
 */
internal class CameraEffectProcessor(
    private val context: Context,
    private val background: () -> CameraBackground?,
    private val onEvent: (EffectHealth.Event) -> Unit,
) : VideoProcessor {
    @Volatile
    private var sink: VideoSink? = null
    private val lock = Any()
    private var capturing = false
    private var worker: Worker? = null

    override fun setSink(sink: VideoSink?) {
        this.sink = sink
    }

    override fun onCapturerStarted(success: Boolean) = synchronized(lock) { capturing = success }

    override fun onCapturerStopped() = synchronized(lock) {
        capturing = false
        worker?.finish()
        worker = null
    }

    /** On the camera's thread, whose GL context the frame belongs to. */
    override fun onFrameCaptured(frame: VideoFrame) {
        val background = background()
        if (background == null) {
            sink?.onFrame(frame)
            return
        }
        val target = synchronized(lock) {
            if (!capturing) return
            worker ?: Worker(EGL14.eglGetCurrentContext()).also { worker = it }
        }
        target.submit(frame, background)
    }

    private inner class Worker(shared: EGLContext) {
        private val thread = HandlerThread("CameraEffect").apply { start() }
        private val handler = Handler(thread.looper)
        private val busy = AtomicBoolean(false)
        private val health = EffectHealth()

        // The rest belongs to the thread.
        private var egl: EglBase? = null
        private var renderer: BackgroundRenderer? = null
        private var converter: YuvConverter? = null
        private val outputs = ArrayList<Output>()
        private var finished = false

        init {
            handler.post {
                try {
                    egl = EglBase.createEgl14(shared, EglBase.CONFIG_PIXEL_BUFFER).apply {
                        createDummyPbufferSurface()
                        makeCurrent()
                    }
                    converter = YuvConverter()
                    renderer = BackgroundRenderer(ModelSegmenter(context))
                } catch (e: Throwable) {
                    // Also a native library that will not load. Every frame now fails, which turns the camera off.
                    Log.e(TAG, "could not start: ${e.message}")
                }
            }
        }

        fun submit(frame: VideoFrame, background: CameraBackground) {
            // The camera waits for its frame to come back, so this only skips what a slow device cannot do.
            if (!busy.compareAndSet(false, true)) return
            frame.retain()
            val posted = handler.post {
                try {
                    process(frame, background)
                } finally {
                    frame.release()
                    busy.set(false)
                }
            }
            if (!posted) frame.release()
        }

        fun finish() {
            handler.post {
                finished = true
                quitWhenReturned()
            }
        }

        private fun process(frame: VideoFrame, background: CameraBackground) {
            if (finished) return
            val output = outputs.firstOrNull { !it.lent }
                ?: if (outputs.size < MAX_OUTPUTS) Output().also(outputs::add) else return
            val start = System.nanoTime()
            val drawn = try {
                renderer?.draw(frame, background, output.picture) != null
            } catch (e: Exception) {
                Log.w(TAG, "frame failed: ${e.message}")
                false
            }
            val now = System.nanoTime()
            health.frame(drawn, (now - start) / 1e6, now / 1e9)?.let(onEvent)
            if (!drawn) return
            output.lent = true
            val buffer = TextureBufferImpl(output.picture.width, output.picture.height, VideoFrame.TextureBuffer.Type.RGB,
                output.picture.textureId, Matrix(), handler, converter, Runnable {
                    handler.post {
                        output.lent = false
                        quitWhenReturned()
                    }
                })
            // Already upright, so nothing is left to rotate.
            val processed = VideoFrame(buffer, 0, frame.timestampNs)
            sink?.onFrame(processed)
            processed.release()
        }

        /** The encoder may still hold a picture when the camera stops; its memory has to outlive that. */
        private fun quitWhenReturned() {
            if (!finished || outputs.any { it.lent }) return
            renderer?.release()
            converter?.release()
            outputs.forEach { it.picture.release() }
            outputs.clear()
            egl?.release()
            egl = null
            thread.quitSafely()
        }
    }

    private class Output {
        val picture = GlTextureFrameBuffer(GLES20.GL_RGBA)
        var lent = false
    }

    private companion object {
        const val TAG = "CameraEffect"

        /** One being drawn, one being encoded and one on the screen, with one to spare. */
        const val MAX_OUTPUTS = 4
    }
}
