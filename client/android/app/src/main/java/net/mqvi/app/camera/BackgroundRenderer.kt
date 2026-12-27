package net.mqvi.app.camera

import android.graphics.Bitmap
import android.opengl.GLES20
import android.opengl.GLUtils
import livekit.org.webrtc.GlRectDrawer
import livekit.org.webrtc.GlShader
import livekit.org.webrtc.GlTextureFrameBuffer
import livekit.org.webrtc.GlUtil
import livekit.org.webrtc.VideoFrame
import livekit.org.webrtc.VideoFrameDrawer
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min

/**
 * Puts a background behind the person, on the graphics card. Every call finds the person in the very
 * frame it is given, so the room never shows where they were a moment ago. LiveKit's own processor
 * reuses older masks and needs CameraX.
 *
 * Lives on one thread with a current GL context, from construction to [release].
 */
internal class BackgroundRenderer(private val segmenter: PersonSegmenter) {
    private val frameDrawer = VideoFrameDrawer()
    private val rectDrawer = GlRectDrawer()
    private val upright = GlTextureFrameBuffer(GLES20.GL_RGBA)
    private val small = GlTextureFrameBuffer(GLES20.GL_RGBA).apply { setSize(PersonSegmenter.SIZE, PersonSegmenter.SIZE) }
    private val room = GlTextureFrameBuffer(GLES20.GL_RGBA)
    private val roomPass = GlTextureFrameBuffer(GLES20.GL_RGBA)
    private val pixels = ByteBuffer.allocateDirect(PersonSegmenter.SIZE * PersonSegmenter.SIZE * 4).order(ByteOrder.nativeOrder())
    private val mask = GlUtil.generateTexture(GLES20.GL_TEXTURE_2D)
    private val picture = GlUtil.generateTexture(GLES20.GL_TEXTURE_2D)
    private var pictureOf: Bitmap? = null

    private val copy = program(COPY)
    private val cutRoom = program(CUT_ROOM)
    private val soften = program(SOFTEN)
    private val overBlur = program(COMPOSE.replace("BACKGROUND", ROOM_COLOR))
    private val overPicture = program(COMPOSE.replace("BACKGROUND", PICTURE_COLOR))

    /** Draws [frame] upright with [background] behind the person into [target], sized to it. */
    fun draw(frame: VideoFrame, background: CameraBackground, target: GlTextureFrameBuffer) {
        val width = frame.rotatedWidth
        val height = frame.rotatedHeight
        upright.setSize(width, height)
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, upright.frameBufferId)
        frameDrawer.drawFrame(frame, rectDrawer, null, 0, 0, width, height)

        // Drawn upside down, so that reading it back gives the top row first.
        pass(copy, small) { texture("image", upright.textureId, 0) }
        pixels.rewind()
        GLES20.glReadPixels(0, 0, small.width, small.height, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, pixels)
        uploadMask(segmenter.mask(pixels))

        target.setSize(width, height)
        when (background) {
            is CameraBackground.Blur -> {
                blurRoom(width, height)
                pass(overBlur, target) {
                    person()
                    texture("background", room.textureId, 2)
                    vector("scale", 1f, 1f)
                }
            }
            is CameraBackground.Image -> {
                val image = if (width > height) background.landscape else background.portrait
                uploadPicture(image)
                val cover = max(width.toFloat() / image.width, height.toFloat() / image.height)
                pass(overPicture, target) {
                    person()
                    texture("background", picture, 2)
                    vector("scale", width / (image.width * cover), height / (image.height * cover))
                }
            }
        }
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, 0)
        // The encoder and the preview read the picture from other contexts.
        GLES20.glFinish()
        GlUtil.checkNoGLES2Error("BackgroundRenderer.draw")
    }

    fun release() {
        listOf(copy, cutRoom, soften, overBlur, overPicture).forEach { it.release() }
        listOf(upright, small, room, roomPass).forEach { it.release() }
        GLES20.glDeleteTextures(2, intArrayOf(mask, picture), 0)
        frameDrawer.release()
        rectDrawer.release()
        segmenter.close()
    }

    /** The room without the person in it, or their colours would glow around them. */
    private fun blurRoom(width: Int, height: Int) {
        val w = max(1, width / BLUR_SCALE)
        val h = max(1, height / BLUR_SCALE)
        room.setSize(w, h)
        roomPass.setSize(w, h)
        pass(cutRoom, room) {
            texture("image", upright.textureId, 0)
            texture("mask", mask, 1)
            vector("texel", 1f / width, 1f / height)
        }
        val kernel = GaussianKernel(min(w, h) * BLUR_SHARE)
        val steps = listOf(Triple(room, roomPass, 1f / w to 0f), Triple(roomPass, room, 0f to 1f / h))
        for ((from, to, step) in steps) {
            pass(soften, to) {
                texture("image", from.textureId, 0)
                vector("step", step.first, step.second)
                GLES20.glUniform1fv(getUniformLocation("weights"), GaussianKernel.TAPS, kernel.weights, 0)
                GLES20.glUniform1fv(getUniformLocation("offsets"), GaussianKernel.TAPS, kernel.offsets, 0)
            }
        }
    }

    private fun GlShader.person() {
        texture("image", upright.textureId, 0)
        texture("mask", mask, 1)
        vector("maskTexel", 1f / PersonSegmenter.SIZE, 1f / PersonSegmenter.SIZE)
    }

    private fun uploadMask(bytes: ByteBuffer) {
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, mask)
        GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 1)
        GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_LUMINANCE, PersonSegmenter.SIZE, PersonSegmenter.SIZE, 0,
            GLES20.GL_LUMINANCE, GLES20.GL_UNSIGNED_BYTE, bytes)
        GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 4)
    }

    private fun uploadPicture(image: Bitmap) {
        if (pictureOf === image) return
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, picture)
        GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, image, 0)
        pictureOf = image
    }

    private fun pass(shader: GlShader, target: GlTextureFrameBuffer, inputs: GlShader.() -> Unit) {
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, target.frameBufferId)
        GLES20.glViewport(0, 0, target.width, target.height)
        GLES20.glDisable(GLES20.GL_BLEND)
        shader.useProgram()
        shader.inputs()
        shader.setVertexAttribArray("corner", 2, CORNERS)
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    }

    private fun GlShader.texture(name: String, id: Int, unit: Int) {
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0 + unit)
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, id)
        GLES20.glUniform1i(getUniformLocation(name), unit)
    }

    private fun GlShader.vector(name: String, x: Float, y: Float) = GLES20.glUniform2f(getUniformLocation(name), x, y)

    private fun program(fragment: String) = GlShader(VERTEX, "precision mediump float;\nvarying vec2 at;\n$fragment")

    private companion object {
        /** Matches the web's and iOS's visible blur: about 22 pixels on a picture 720 pixels high. */
        const val BLUR_SHARE = 22f / 720f

        /** The blur hides detail anyway, so it is computed on a quarter of the size. */
        const val BLUR_SCALE = 4

        val CORNERS = GlUtil.createFloatBuffer(floatArrayOf(0f, 0f, 1f, 0f, 0f, 1f, 1f, 1f))

        const val VERTEX = """
            attribute vec2 corner;
            varying vec2 at;
            void main() {
                at = corner;
                gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
            }"""

        const val COPY = """
            uniform sampler2D image;
            void main() { gl_FragColor = texture2D(image, vec2(at.x, 1.0 - at.y)); }"""

        /** The colour is multiplied by how much of it is room; four samples keep fine detail from flickering. */
        const val CUT_ROOM = """
            uniform sampler2D image;
            uniform sampler2D mask;
            uniform highp vec2 texel;
            vec4 part(highp vec2 p) {
                float room = 1.0 - texture2D(mask, vec2(p.x, 1.0 - p.y)).r;
                return vec4(texture2D(image, p).rgb * room, room);
            }
            void main() {
                gl_FragColor = (part(at + texel) + part(at - texel) +
                    part(at + vec2(texel.x, -texel.y)) + part(at - vec2(texel.x, -texel.y))) * 0.25;
            }"""

        const val SOFTEN = """
            uniform sampler2D image;
            uniform highp vec2 step;
            uniform float weights[${GaussianKernel.TAPS}];
            uniform highp float offsets[${GaussianKernel.TAPS}];
            void main() {
                vec4 sum = texture2D(image, at) * weights[0];
                for (int i = 1; i < ${GaussianKernel.TAPS}; i++) {
                    sum += (texture2D(image, at + step * offsets[i]) + texture2D(image, at - step * offsets[i])) * weights[i];
                }
                gl_FragColor = sum;
            }"""

        /** What the blur collected, divided by how much of it was room. */
        const val ROOM_COLOR = "vec4 c = texture2D(background, p); return c.rgb / max(c.a, 0.02);"
        const val PICTURE_COLOR = "return texture2D(background, vec2(p.x, 1.0 - p.y)).rgb;"

        /** The mask is far coarser than the picture: four samples round off its steps. */
        const val COMPOSE = """
            uniform sampler2D image;
            uniform sampler2D mask;
            uniform sampler2D background;
            uniform highp vec2 maskTexel;
            uniform highp vec2 scale;
            float person(highp vec2 p) { return texture2D(mask, vec2(p.x, 1.0 - p.y)).r; }
            vec3 behind(highp vec2 p) { BACKGROUND }
            void main() {
                highp vec2 d = maskTexel * 0.75;
                float share = (person(at + d) + person(at - d) +
                    person(at + vec2(d.x, -d.y)) + person(at - vec2(d.x, -d.y))) * 0.25;
                gl_FragColor = vec4(mix(behind((at - 0.5) * scale + 0.5), texture2D(image, at).rgb, share), 1.0);
            }"""
    }
}

/** One side of a Gaussian, neighbours merged in pairs so that one filtered read takes two of them. */
internal class GaussianKernel(sigma: Float) {
    val weights = FloatArray(TAPS)
    val offsets = FloatArray(TAPS)

    init {
        val radius = min(ceil(sigma * 2.5f).toInt(), (TAPS - 1) * 2)
        fun weight(at: Int) = if (at > radius) 0f else exp(-(at * at) / (2 * sigma * sigma))
        weights[0] = weight(0)
        var total = weights[0]
        for (tap in 1 until TAPS) {
            val near = weight(tap * 2 - 1)
            val far = weight(tap * 2)
            val both = near + far
            if (both == 0f) break
            weights[tap] = both
            offsets[tap] = ((tap * 2 - 1) * near + tap * 2 * far) / both
            total += 2 * both
        }
        for (tap in weights.indices) weights[tap] /= total
    }

    companion object {
        const val TAPS = 10
    }
}
