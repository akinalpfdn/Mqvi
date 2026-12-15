package net.mqvi.app

import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// null means permanently unreadable. Propagate transient provider and I/O
// failures so the plugin preserves the file for the next unlocked read.
internal fun openRememberedLogin(bytes: ByteArray, scope: String, getKey: () -> SecretKey?): String? {
    if (bytes.size <= 12 + 16) return null
    val key = getKey() ?: return null
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, 12))
    cipher.updateAAD(scope.toByteArray())
    return try {
        String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8)
    } catch (_: AEADBadTagException) {
        null
    }
}
