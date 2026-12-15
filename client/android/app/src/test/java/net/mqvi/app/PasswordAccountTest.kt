package net.mqvi.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class PasswordAccountTest {
    @Test fun onlyReturnsUsernamesForTheExactServer() {
        val live = PasswordAccount("https://mqvi.net/")
        assertEquals("alice@mqvi.net", live.id("alice"))
        assertEquals("alice", live.username(live.id("alice")))
        for (other in listOf("test.mqvi.net", "mqvi.net:444", "mqvi.net/other", "mqvi.net.example")) {
            val account = PasswordAccount("https://$other")
            assertNull(account.username(live.id("alice")))
            assertNull(live.username(account.id("alice")))
            assertEquals("alice", account.username(account.id("alice")))
        }
        assertNull(live.username("alice"))
        assertNull(live.username("alice@test.mqvi.net@mqvi.net"))
    }

    @Test fun rejectsInsecureOrAmbiguousIdentifiers() {
        for (server in listOf("http://mqvi.net", "https://user@mqvi.net", "https://mqvi.net/?a=b")) {
            assertThrows(IllegalArgumentException::class.java) { PasswordAccount(server) }
        }
        assertThrows(IllegalArgumentException::class.java) { PasswordAccount("https://mqvi.net").id("user@host") }
    }
}
