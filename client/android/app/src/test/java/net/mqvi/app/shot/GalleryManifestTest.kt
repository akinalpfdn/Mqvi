package net.mqvi.app.shot

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class GalleryManifestTest {
    @Test
    fun `should name the gallery's service, or Android hides it and the row never shows`() {
        val asked = File("src/main/AndroidManifest.xml").readText().substringAfter("<queries>", "").substringBefore("</queries>")
        assertTrue(asked.contains("com.android.photopicker.core.embedded.EmbeddedService.BIND"))
    }
}
