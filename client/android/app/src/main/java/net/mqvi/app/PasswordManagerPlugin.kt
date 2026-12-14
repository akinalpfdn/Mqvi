package net.mqvi.app

import android.app.Activity
import android.content.pm.ApplicationInfo
import android.os.Build
import android.util.Log
import android.view.autofill.AutofillManager
import androidx.credentials.CreatePasswordRequest
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPasswordOption
import androidx.credentials.PasswordCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.CreateCredentialInterruptedException
import androidx.credentials.exceptions.CreateCredentialNoCreateOptionException
import androidx.credentials.exceptions.CreateCredentialProviderConfigurationException
import androidx.credentials.exceptions.CreateCredentialUnsupportedException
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
    // Debug diagnostics accept only fixed events. Never print bridge arguments,
    // credential responses, provider exception messages or stack traces.
    private enum class Event {
        READY, LOGGING_BLOCKED, BUSY, INACTIVE, PICK, PICK_EMPTY, PICK_CANCELLED,
        PICK_SELECTED, PICK_OTHER_SERVER, SKIP_PROVIDER, SKIP_SAVED, SKIP_CANCELLED,
        SKIP_UNKNOWN, SAVE_RECEIVED, CREATE_REQUEST, CREATE_OK, CREATE_CANCELLED,
        NO_PROVIDER, MISCONFIGURED, UNSUPPORTED, INTERRUPTED, INVALID_INPUT, FAILED
    }

    private fun trace(event: Event) {
        if (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            Log.d("MqviCredFlow", event.name)
        }
    }

    override fun load() {
        trace(if (bridge.config.isLoggingEnabled) Event.LOGGING_BLOCKED else Event.READY)
    }

    // The main dispatcher owns the activity and the single active system dialog.
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var showing = false

    @PluginMethod
    fun choose(call: PluginCall) = prompt(call) { host, manager, account ->
        trace(Event.PICK)
        val request = GetCredentialRequest.Builder()
            .addCredentialOption(GetPasswordOption(isAutoSelectAllowed = false))
            .setPreferImmediatelyAvailableCredentials(call.getBoolean("automatic") == true)
            .build()
        val selected = manager.getCredential(host, request).credential as? PasswordCredential
            ?: throw NoCredentialException()
        val username = account.username(selected.id)
        if (username == null) {
            trace(Event.PICK_OTHER_SERVER)
            result("wrongServer")
        } else {
            trace(Event.PICK_SELECTED)
            result("selected").apply {
                put("username", username)
                put("password", selected.password)
            }
        }
    }

    // Never let a second, unscoped WebView prompt race Credential Manager.
    @PluginMethod
    fun dismissAutofill(call: PluginCall) {
        trace(when (call.getString("reason")) {
            "provider" -> Event.SKIP_PROVIDER
            "saved" -> Event.SKIP_SAVED
            "cancelled" -> Event.SKIP_CANCELLED
            else -> Event.SKIP_UNKNOWN
        })
        bridge.executeOnMainThread {
            val host = activity
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && host != null && !host.isDestroyed) {
                    host.getSystemService(AutofillManager::class.java)?.cancel()
                }
                call.resolve()
            } catch (_: Exception) {
                call.reject("Autofill unavailable")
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
        val request = CreatePasswordRequest(id, password)
        trace(Event.CREATE_REQUEST)
        manager.createCredential(host, request)
        trace(Event.CREATE_OK)
        result("saved")
    }

    private fun result(status: String) = JSObject().apply { put("status", status) }

    private fun prompt(
        call: PluginCall,
        action: suspend (Activity, CredentialManager, PasswordAccount) -> JSObject
    ) {
        if (call.methodName == "offerSave") trace(Event.SAVE_RECEIVED)
        scope.launch {
            val host = activity
            if (showing || host == null || host.isFinishing || host.isDestroyed || bridge.config.isLoggingEnabled) {
                trace(when {
                    showing -> Event.BUSY
                    bridge.config.isLoggingEnabled -> Event.LOGGING_BLOCKED
                    else -> Event.INACTIVE
                })
                call.reject("Password manager unavailable")
                return@launch
            }
            showing = true
            try {
                val account = PasswordAccount(call.getString("server").orEmpty())
                val response = action(host, CredentialManager.create(host), account)
                if (host.isDestroyed || host.isFinishing) {
                    trace(Event.INACTIVE)
                    call.resolve(result("cancelled"))
                } else call.resolve(response)
            } catch (_: NoCredentialException) {
                trace(Event.PICK_EMPTY)
                call.resolve(result("empty"))
            } catch (_: GetCredentialCancellationException) {
                trace(Event.PICK_CANCELLED)
                call.resolve(result("cancelled"))
            } catch (_: CreateCredentialCancellationException) {
                trace(Event.CREATE_CANCELLED)
                call.resolve(result("cancelled"))
            } catch (error: CancellationException) {
                trace(Event.INTERRUPTED)
                call.resolve(result("cancelled"))
                throw error
            } catch (error: Exception) {
                trace(when (error) {
                    is CreateCredentialNoCreateOptionException -> Event.NO_PROVIDER
                    is CreateCredentialProviderConfigurationException -> Event.MISCONFIGURED
                    is CreateCredentialUnsupportedException -> Event.UNSUPPORTED
                    is CreateCredentialInterruptedException -> Event.INTERRUPTED
                    is IllegalArgumentException -> Event.INVALID_INPUT
                    else -> Event.FAILED
                })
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
