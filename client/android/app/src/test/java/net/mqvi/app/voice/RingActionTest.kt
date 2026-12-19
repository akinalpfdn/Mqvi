package net.mqvi.app.voice

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RingActionTest {
    @Test
    fun addingAccountToAnOlderRegistrationPreservesTheRingButChangingOwnerCancelsIt() {
        val url = "https://test.mqvi.net"
        val old = mapOf("server" to url, "id" to "device")
        val current = old + ("account" to "me")
        assertTrue(RingAction.sameOwner(old, url, "device", "me"))
        assertTrue(RingAction.sameOwner(current, url, "device", "me"))
        assertFalse(RingAction.sameOwner(current, url, "device", "other"))
        assertFalse(RingAction.sameOwner(current, url, "new", "me"))
        assertFalse(RingAction.sameOwner(current, "https://mqvi.net", "device", "me"))
    }

    @Test
    fun acceptsHttpsRegardlessOfSchemeCase() {
        for (scheme in listOf("https", "Https", "HTTPS", "hTtPs")) {
            assertTrue(scheme, RingAction.isValidServer("$scheme://example.invalid:8443/mqvi"))
        }
    }

    @Test
    fun rejectsNonHttpsAndAmbiguousRingDestinations() {
        for (server in listOf(
            "http://example.invalid", "https:///missing", "//example.invalid", "not a URI",
            "HTTPS://user@example.invalid", "https://example.invalid?query", "https://example.invalid#fragment"
        )) {
            assertFalse(server, RingAction.isValidServer(server))
        }
    }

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
