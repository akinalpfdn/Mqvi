package net.mqvi.app.camera

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GaussianKernelTest {
    @Test
    fun `should keep the brightness for every picture size`() {
        for (sigma in listOf(.5f, 2f, 5.5f, 8f, 20f)) {
            val kernel = GaussianKernel(sigma)
            assertEquals("sigma $sigma", 1f, kernel.weights[0] + 2 * kernel.weights.drop(1).sum(), 1e-4f)
        }
    }

    @Test
    fun `should spread as far as it was asked to`() {
        val kernel = GaussianKernel(5.5f)
        val variance = 2 * kernel.weights.indices.sumOf { (kernel.weights[it] * kernel.offsets[it] * kernel.offsets[it]).toDouble() }
        assertTrue("spread ${Math.sqrt(variance)}", Math.sqrt(variance) in 5.0..5.6)
    }
}
