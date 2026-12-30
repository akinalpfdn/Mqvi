package net.mqvi.app.shot

import androidx.camera.core.ImageCapture.FLASH_MODE_AUTO
import androidx.camera.core.ImageCapture.FLASH_MODE_OFF
import androidx.camera.core.ImageCapture.FLASH_MODE_ON
import androidx.camera.core.ImageCapture.FLASH_MODE_SCREEN
import org.junit.Assert.assertEquals
import org.junit.Test

class PhotoFlashTest {
    @Test
    fun `should use the screen for a front camera without a light alone, since CameraX refuses it for any other`() {
        val modes = Flash.entries.associateWith { flash ->
            listOf(true to true, true to false, false to true, false to false).map { (front, lit) -> photoFlash(flash, front, lit) }
        }
        assertEquals(mapOf(
            // Front with a light, front without, back with, back without.
            Flash.OFF to listOf(FLASH_MODE_OFF, FLASH_MODE_OFF, FLASH_MODE_OFF, FLASH_MODE_OFF),
            Flash.AUTO to listOf(FLASH_MODE_AUTO, FLASH_MODE_OFF, FLASH_MODE_AUTO, FLASH_MODE_OFF),
            Flash.ON to listOf(FLASH_MODE_ON, FLASH_MODE_SCREEN, FLASH_MODE_ON, FLASH_MODE_OFF),
        ), modes)
    }
}
