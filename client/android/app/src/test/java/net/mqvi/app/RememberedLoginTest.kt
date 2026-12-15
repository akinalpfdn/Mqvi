package net.mqvi.app

import java.security.KeyStoreException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class RememberedLoginTest {
    private val key = KeyGenerator.getInstance("AES").generateKey()
    private val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
        init(Cipher.ENCRYPT_MODE, key)
        updateAAD("scope".toByteArray())
    }
    private val bytes = cipher.iv + cipher.doFinal("fixture".toByteArray())

    @Test fun missingKeyTruncationAndBrokenAuthenticationArePermanent() {
        assertNull(openRememberedLogin(bytes, "scope") { null })
        assertNull(openRememberedLogin(bytes.copyOf(16), "scope") { key })
        assertNull(openRememberedLogin(bytes, "foreign") { key })
        assertEquals("fixture", openRememberedLogin(bytes, "scope") { key })
    }

    @Test fun aTemporaryFailureIsNotTreatedAsCorruption() {
        assertThrows(KeyStoreException::class.java) {
            openRememberedLogin(bytes, "scope") { throw KeyStoreException() }
        }
    }
}
