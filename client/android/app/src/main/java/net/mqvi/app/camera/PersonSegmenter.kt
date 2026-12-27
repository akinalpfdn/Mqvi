package net.mqvi.app.camera

import android.content.Context
import org.tensorflow.lite.Interpreter
import java.io.Closeable
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Finds the person in a small upright picture. Used and closed on one thread. */
internal interface PersonSegmenter : Closeable {
    /**
     * [rgba]: [SIZE] x [SIZE] pixels, the top row first. The answer has one byte per pixel in the
     * same order, 255 where the person is. It is only valid until the next call.
     */
    fun mask(rgba: ByteBuffer): ByteBuffer

    companion object {
        const val SIZE = 256
    }
}

/**
 * The model the web uses (client/src/camera/selfie_segmenter.tflite), run on the processor.
 * client/scripts/convert-selfie-model.py writes this copy of it: the original ends in a layer only
 * MediaPipe knows, and that runtime is several times the size of this one.
 */
internal class ModelSegmenter(context: Context) : PersonSegmenter {
    private val pixels = ByteArray(COUNT * 4)
    private val floats = FloatArray(COUNT * 3)
    private val input = direct(COUNT * 3 * Float.SIZE_BYTES)
    private val output = direct(COUNT * Float.SIZE_BYTES)
    private val shares = FloatArray(COUNT)
    private val bytes = ByteArray(COUNT)
    private val mask = direct(COUNT)
    private val interpreter: Interpreter

    init {
        val file = context.assets.open("person_mask.tflite").use { it.readBytes() }
        val model = direct(file.size).apply { put(file); rewind() }
        interpreter = Interpreter(model, Interpreter.Options().setNumThreads(THREADS))
    }

    override fun mask(rgba: ByteBuffer): ByteBuffer {
        rgba.rewind()
        rgba.get(pixels)
        var from = 0
        var to = 0
        while (to < floats.size) {
            floats[to++] = UNIT[pixels[from].toInt() and 0xff]
            floats[to++] = UNIT[pixels[from + 1].toInt() and 0xff]
            floats[to++] = UNIT[pixels[from + 2].toInt() and 0xff]
            from += 4
        }
        input.rewind()
        input.asFloatBuffer().put(floats)
        output.rewind()
        interpreter.run(input, output)
        output.rewind()
        output.asFloatBuffer().get(shares)
        for (i in bytes.indices) bytes[i] = (shares[i].coerceIn(0f, 1f) * 255f + .5f).toInt().toByte()
        mask.rewind()
        mask.put(bytes)
        mask.rewind()
        return mask
    }

    override fun close() = interpreter.close()

    private companion object {
        const val COUNT = PersonSegmenter.SIZE * PersonSegmenter.SIZE
        const val THREADS = 4
        val UNIT = FloatArray(256) { it / 255f }

        fun direct(size: Int): ByteBuffer = ByteBuffer.allocateDirect(size).order(ByteOrder.nativeOrder())
    }
}
