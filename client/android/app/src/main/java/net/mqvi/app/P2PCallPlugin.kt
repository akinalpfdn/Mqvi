package net.mqvi.app

import android.app.NotificationManager
import android.content.Context
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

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
    fun cancelIncomingCall(call: PluginCall) {
        cancelCallNotification(context)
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
        fun cancelCallNotification(context: Context, id: String? = null) {
            val notifications = context.getSystemService(NotificationManager::class.java)
            val tag = MqviMessagingService.CALL_NOTIFICATION_ID
            if (id == null || notifications.activeNotifications.any {
                    it.id == tag && it.notification.extras.getString("call_id") == id
                }) notifications.cancel(tag)
        }
    }
}
