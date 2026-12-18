package net.mqvi.app

import android.app.NotificationManager
import android.content.Context
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import net.mqvi.app.voice.RingWindow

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
        if (call.getBoolean("overlay") != true || MainActivity.isAppForeground) {
            cancelCallNotification(context, call.getString("call_id"))
        }
        call.resolve()
    }

    @PluginMethod
    fun bindRing(call: PluginCall) {
        try {
            net.mqvi.app.voice.RingAction.bind(context, call.getString("server"), call.getString("registration"))
            call.resolve()
        } catch (_: Exception) {
            call.reject("Invalid registration")
        }
    }

    companion object {
        private var window: RingWindow? = null

        @Synchronized
        internal fun rings(context: Context): RingWindow {
            window?.let { return it }
            val posted = context.getSystemService(NotificationManager::class.java)
                .activeNotifications.firstOrNull { it.tag == null && it.id == MqviMessagingService.CALL_NOTIFICATION_ID }
            return RingWindow(posted?.notification?.extras?.getString("call_id")).also { window = it }
        }

        fun cancelCallNotification(context: Context, id: String?) {
            if (id == null) return
            rings(context).close(id) {
                context.getSystemService(NotificationManager::class.java).cancel(MqviMessagingService.CALL_NOTIFICATION_ID)
            }
        }
    }
}
