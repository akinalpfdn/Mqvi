package net.mqvi.app.voice

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RingActionTest {
    @Test
    fun onlyBoundCanonicalRingsOfferActions() {
        val id = "50a87925-842c-4370-aa75-f3da297363b0"
        val key = "a9".repeat(32)
        val server = "https://example.invalid"
        assertTrue(RingAction.matches(id, "device", key, server))
        assertFalse(RingAction.matches(id, "device", key, null))
        assertFalse(RingAction.matches(id, "", key, server))
        assertFalse(RingAction.matches("$id/other", "device", key, server))
        assertFalse(RingAction.matches(id, "device", key.drop(1), server))
        assertFalse(RingAction.matches(id, "device", "z".repeat(64), server))
    }
}
