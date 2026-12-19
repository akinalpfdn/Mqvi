package net.mqvi.app

import android.app.NotificationManager
import android.content.Context
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import net.mqvi.app.voice.RingAction
import net.mqvi.app.voice.RingWindow
import net.mqvi.app.voice.VoiceHost

/**
 * Lets the web layer cancel the ringing incoming-call notification. MqviMessagingService
 * posts it natively, so without this bridge JS has no way to stop it — which is what left
 * a phone ringing after the call was answered on another device.
 *
 * iOS registers a different surface under the same "P2PCall" name (CallKit + VoIP token);
 * callers route by platform in src/native/p2pCall.ts.
 */
@CapacitorPlugin(name = "P2PCall")
class P2PCallPlugin : Plugin() {

    @PluginMethod
    fun fullScreenAccess(call: PluginCall) {
        val supported = Build.VERSION.SDK_INT >= 34
        val allowed = supported && context.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()
        call.resolve(JSObject().put("supported", supported).put("allowed", allowed))
    }

    @PluginMethod
    fun openFullScreenSettings(call: PluginCall) {
        if (Build.VERSION.SDK_INT < 34) return call.unavailable()
        activity.runOnUiThread {
            if (!MainActivity.isAppForeground) {
                call.reject("App is not in the foreground")
                return@runOnUiThread
            }
            val settings = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                Uri.fromParts("package", context.packageName, null))
            try {
                activity.startActivity(settings)
                call.resolve()
            } catch (_: ActivityNotFoundException) {
                call.unavailable()
            } catch (_: SecurityException) {
                call.reject("Cannot open full-screen call settings")
            }
        }
    }

    @PluginMethod
    fun cancelIncomingCall(call: PluginCall) {
        val id = call.getString("call_id") ?: return call.reject("Missing call id")
        if (call.getBoolean("overlay") == true) {
            if (MainActivity.isAppForeground) rings(context).silence(id) { cancelAlert(context) }
        } else if (call.getBoolean("answering") == true) {
            answerNotification(context, id)
        } else {
            cancelCallNotification(context, id)
        }
        call.resolve()
    }

    @PluginMethod
    fun bindRing(call: PluginCall) {
        val app = context.applicationContext
        main.post {
            try {
                val changed = rings(app).rebind(
                    update = { RingAction.bind(app, call.getString("server"), call.getString("registration")) },
                    cancel = { cancelAlert(app) },
                )
                if (changed) VoiceHost.onBindingChanged()
                call.resolve()
            } catch (_: Exception) {
                call.reject("Invalid registration")
            }
        }
    }

    companion object {
        private val main by lazy { Handler(Looper.getMainLooper()) }
        private var window: RingWindow? = null

        @Synchronized
        internal fun rings(context: Context): RingWindow {
            window?.let { return it }
            val posted = context.getSystemService(NotificationManager::class.java)
                .activeNotifications.firstOrNull { it.tag == null && it.id == MqviMessagingService.CALL_NOTIFICATION_ID }
            val extras = posted?.notification?.extras
            return RingWindow(extras?.getString("call_id"), extras?.getLong("deadline") ?: 0L).also { window = it }
        }

        private fun cancelAlert(context: Context) {
            context.getSystemService(NotificationManager::class.java).cancel(MqviMessagingService.CALL_NOTIFICATION_ID)
        }

        fun takeNotification(context: Context, id: String): Boolean =
            rings(context).take(id, SystemClock.elapsedRealtime()) { cancelAlert(context) }

        fun declineNotification(context: Context, id: String): Boolean =
            rings(context).decline(id) { cancelAlert(context) }

        fun answerNotification(context: Context, id: String) {
            rings(context).close(id) { cancelAlert(context) }
            main.post { VoiceHost.onAnswering(id) }
        }

        fun cancelCallNotification(context: Context, id: String?) {
            if (id == null) return
            rings(context).close(id) { cancelAlert(context) }
            main.post { VoiceHost.onRingCancelled(id) }
        }
    }
}
