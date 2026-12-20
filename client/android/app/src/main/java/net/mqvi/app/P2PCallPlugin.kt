package net.mqvi.app

import android.Manifest
import android.app.NotificationManager
import android.content.pm.PackageManager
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
import net.mqvi.app.voice.TelecomRedial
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

    // BridgeActivity forwards both its initial launch and later singleTask intents here.
    override fun handleOnNewIntent(intent: Intent) {
        if (intent.action != TelecomRedial.ACTION || !TelecomRedial.supported ||
            intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        val uuid = intent.getStringExtra(TelecomRedial.EXTRA_UUID) ?: return
        // A malformed explicit choice must never fall back to a previous video call.
        val callType = if (intent.hasExtra(TelecomRedial.EXTRA_CALL_TYPE)) {
            intent.getIntExtra(TelecomRedial.EXTRA_CALL_TYPE, -1)
        } else null
        intent.removeExtra(TelecomRedial.EXTRA_UUID)
        val now = SystemClock.elapsedRealtime()
        TelecomRedial.run(context) {
            if (enqueue(uuid, now, callType)) main.post { notifyListeners("redial", JSObject()) }
        }
    }

    @PluginMethod
    fun takeRedial(call: PluginCall) {
        if (!TelecomRedial.supported) return call.resolve(JSObject())
        val app = context.applicationContext
        TelecomRedial.run(app, failed = { call.reject("Cannot read callback history") }) {
            val target = take(call.getString("account"), call.getString("server"), SystemClock.elapsedRealtime())
            if (target == null) {
                call.resolve(JSObject())
                return@run
            }
            main.post {
                val response = JSObject()
                when {
                    !MainActivity.isAppForeground || VoiceHost.busy() || rings(app).isRinging(SystemClock.elapsedRealtime()) ->
                        response.put("status", "unavailable")
                    app.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED ->
                        response.put("status", "microphone")
                    else -> response.put("status", "ready").put("peer", target.peer).put("video", target.video)
                }
                call.resolve(response)
            }
        }
    }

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
    fun groupNames(call: PluginCall) {
        main.post {
            RingAction.saveGroups(context, call.getString("server"), call.getString("account"), call.getObject("names"))
            call.resolve()
        }
    }

    @PluginMethod
    fun bindRing(call: PluginCall) {
        val app = context.applicationContext
        main.post {
            try {
                val server = call.getString("server")
                val changed = rings(app).rebind(
                    update = { RingAction.bind(app, server, call.getString("registration"), call.getString("account")) },
                    cancel = { cancelAlert(app) },
                )
                if (changed) VoiceHost.onBindingChanged()
                if (server == null && TelecomRedial.supported) TelecomRedial.run(app) { clear() }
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
