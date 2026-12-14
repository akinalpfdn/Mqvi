package net.mqvi.app

import android.app.Activity
import android.os.Build
import android.view.autofill.AutofillManager
import androidx.credentials.CreatePasswordRequest
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPasswordOption
import androidx.credentials.PasswordCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.NoCredentialException
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.net.URI

// Credential Manager groups passwords by app. Keep the full HTTPS server in each
// account id and check it before allowing a password to cross the WebView bridge.
internal class PasswordAccount(server: String) {
    private val suffix: String

    init {
        val uri = URI(server)
        require(uri.scheme == "https" && uri.host != null && uri.rawUserInfo == null)
        require(uri.rawQuery == null && uri.rawFragment == null)
        suffix = "@" + uri.rawAuthority + uri.rawPath.orEmpty().let { if (it == "/") "" else it }
    }

    fun id(username: String): String {
        require(validName.matches(username))
        return username + suffix
    }

    fun username(id: String): String? {
        val username = id.substringBefore('@')
        return username.takeIf { validName.matches(it) && id == it + suffix }
    }

    private companion object {
        val validName = Regex("[A-Za-z0-9_]{3,32}")
    }
}

@CapacitorPlugin(name = "PasswordManager")
class PasswordManagerPlugin : Plugin() {
    // The main dispatcher owns the activity and the single active system dialog.
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var showing = false

    @PluginMethod
    fun choose(call: PluginCall) = prompt(call) { host, manager, account ->
        val request = GetCredentialRequest.Builder()
            .addCredentialOption(GetPasswordOption(isAutoSelectAllowed = false))
            .setPreferImmediatelyAvailableCredentials(call.getBoolean("automatic") == true)
            .build()
        val selected = manager.getCredential(host, request).credential as? PasswordCredential
            ?: throw NoCredentialException()
        val username = account.username(selected.id)
        if (username == null) {
            result("wrongServer")
        } else {
            result("selected").apply {
                put("username", username)
                put("password", selected.password)
            }
        }
    }

    @PluginMethod
    fun offerSave(call: PluginCall) = prompt(call) { host, manager, account ->
        val id = account.id(call.getString("username").orEmpty())
        val password = requireNotNull(call.getString("password"))
        require(password.length in 1..8192)
        // The explicit request owns the save UI. Do not also commit a WebView save.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            host.getSystemService(AutofillManager::class.java)?.cancel()
        }
        manager.createCredential(host, CreatePasswordRequest(id, password))
        result("saved")
    }

    private fun result(status: String) = JSObject().apply { put("status", status) }

    private fun prompt(
        call: PluginCall,
        action: suspend (Activity, CredentialManager, PasswordAccount) -> JSObject
    ) {
        scope.launch {
            val host = activity
            if (showing || host == null || host.isFinishing || host.isDestroyed || bridge.config.isLoggingEnabled) {
                call.reject("Password manager unavailable")
                return@launch
            }
            showing = true
            try {
                val account = PasswordAccount(call.getString("server").orEmpty())
                val response = action(host, CredentialManager.create(host), account)
                if (host.isDestroyed || host.isFinishing) call.resolve(result("cancelled"))
                else call.resolve(response)
            } catch (_: NoCredentialException) {
                call.resolve(result("empty"))
            } catch (_: GetCredentialCancellationException) {
                call.resolve(result("cancelled"))
            } catch (_: CreateCredentialCancellationException) {
                call.resolve(result("cancelled"))
            } catch (error: CancellationException) {
                call.resolve(result("cancelled"))
                throw error
            } catch (_: Exception) {
                call.reject("Password manager unavailable")
            } finally {
                showing = false
            }
        }
    }

    override fun handleOnDestroy() {
        scope.cancel()
        super.handleOnDestroy()
    }
}
