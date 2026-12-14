package net.mqvi.app

import android.os.UserManager
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

@CapacitorPlugin(name = "RememberedLogin")
class RememberedLoginPlugin : Plugin() {
    // Capacitor dispatches calls on its serial worker. Keep the key and file operations together.
    private val keyStore by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

    private val alias = "net.mqvi.remembered-login.v1"

    private fun existingKey(): SecretKey? {
        check(context.getSystemService(UserManager::class.java)?.isUserUnlocked == true)
        val key = keyStore.getKey(alias, null)
        // A temporarily unavailable alias must never be overwritten.
        if (key == null && !keyStore.containsAlias(alias)) return null
        return requireNotNull(key as? SecretKey)
    }

    private fun createKey(): SecretKey {
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build()
        )
        return generator.generateKey()
    }

    private fun access(call: PluginCall, action: (AtomicFile, String) -> Unit) {
        val scope = call.getString("scope").orEmpty()
        if (!scope.matches(Regex("[0-9a-f]{64}"))) {
            call.reject("Invalid login scope")
            return
        }
        try {
            action(AtomicFile(File(context.noBackupFilesDir, "login-$scope")), scope)
        } catch (_: Exception) {
            call.reject("Login storage unavailable")
        }
    }

    @PluginMethod
    fun read(call: PluginCall) = access(call) { file, scope ->
        val reply = JSObject()
        if (file.baseFile.exists()) {
            val bytes = file.readFully()
            val value = try {
                openRememberedLogin(bytes, scope, ::existingKey)
            } catch (_: KeyPermanentlyInvalidatedException) {
                null
            }
            if (value == null) {
                file.delete()
                call.reject("Stored login is unreadable")
                return@access
            }
            reply.put("value", value)
        }
        call.resolve(reply)
    }

    @PluginMethod
    fun save(call: PluginCall) = access(call) { file, scope ->
        val value = requireNotNull(call.getString("value"))
        require(value.length in 1..8192)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        try {
            cipher.init(Cipher.ENCRYPT_MODE, existingKey() ?: createKey())
        } catch (_: KeyPermanentlyInvalidatedException) {
            // Replace an unusable shared key only on an explicit save.
            cipher.init(Cipher.ENCRYPT_MODE, createKey())
        }
        cipher.updateAAD(scope.toByteArray())
        require(cipher.iv.size == 12)
        val bytes = cipher.iv + cipher.doFinal(value.toByteArray())
        val stream = file.startWrite()
        try {
            stream.write(bytes)
            file.finishWrite(stream)
        } catch (failure: Exception) {
            file.failWrite(stream)
            throw failure
        }
        check(file.readFully().contentEquals(bytes))
        call.resolve()
    }

    @PluginMethod
    fun forget(call: PluginCall) = access(call) { file, _ ->
        file.delete()
        check(!file.baseFile.exists())
        call.resolve()
    }
}
