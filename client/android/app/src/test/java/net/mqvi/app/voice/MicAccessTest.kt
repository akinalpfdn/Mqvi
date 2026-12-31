package net.mqvi.app.voice

import net.mqvi.app.voice.MicAccess.Status
import net.mqvi.app.voice.MicAccess.statusOf
import org.junit.Assert.assertEquals
import org.junit.Test

class MicAccessTest {
    @Test
    fun `should tell a question that can still be asked from one that only the settings answer`() {
        assertEquals(Status.PROMPT, statusOf(granted = false, refusedOnce = false, asked = false))
        assertEquals(Status.PROMPT, statusOf(granted = false, refusedOnce = true, asked = true))
        assertEquals(Status.DENIED, statusOf(granted = false, refusedOnce = false, asked = true))
        assertEquals(Status.GRANTED, statusOf(granted = true, refusedOnce = false, asked = true))
    }
}
