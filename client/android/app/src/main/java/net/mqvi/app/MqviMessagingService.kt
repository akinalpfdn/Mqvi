package net.mqvi.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.widget.RemoteViews
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import com.capacitorjs.plugins.pushnotifications.MessagingService
import com.google.firebase.messaging.RemoteMessage
import net.mqvi.app.voice.RingAction
import net.mqvi.app.voice.RingWindow
import net.mqvi.app.voice.VoiceHost

/**
 * Intercepts incoming-call data messages to show a ringing notification, and delegates
 * every other message — DM notifications, token refresh — to the Capacitor base service
 * via super (so DMs + token sync are unchanged).
 *
 * The call notification is posted directly (no foreground service — starting a FGS from
 * a background FCM throws on Android 12+ and dropped the notification entirely). The
 * ringtone loops via FLAG_INSISTENT until the user taps/dismisses it or the remaining
 * ring window expires. The channel uses the ringtone sound + a long
 * vibration pattern so it rings like a call, not a one-shot message beep.
 */
class MqviMessagingService : MessagingService() {

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        if (remoteMessage.data["type"] in setOf("call", "group_call")) {
            showIncomingCall(remoteMessage.data)
            return // handled natively — don't let Capacitor fire pushNotificationReceived
        }
        if (remoteMessage.data["type"] == "call_cancel") {
            // Caller hung up, call timed out, or it was answered on another of the user's
            // devices — stop the incoming-call ring.
            P2PCallPlugin.cancelCallNotification(this, remoteMessage.data["call_id"])
            return
        }
        if (remoteMessage.data["type"] == "dm_read") {
            // The user read this conversation on another device — retract what we posted.
            cancelDmNotifications(remoteMessage.data["dm_channel_id"].orEmpty())
            return
        }
        super.onMessageReceived(remoteMessage)
    }

    /**
     * DM notifications are posted by the FCM SDK itself while the app is backgrounded, so
     * onMessageReceived never sees them and we never learn their notification id. The tag
     * the server sets on them (AndroidNotification.tag) is the only handle we have, hence
     * the scan over what is currently showing.
     */
    private fun cancelDmNotifications(dmChannelId: String) {
        if (dmChannelId.isEmpty()) return
        val tag = "dm:$dmChannelId"
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        for (posted in nm.activeNotifications) {
            if (posted.tag == tag) nm.cancel(posted.tag, posted.id)
        }
    }

    private fun showIncomingCall(data: Map<String, String>) {
        val deadline = RingWindow.deadline(SystemClock.elapsedRealtime())
        val callId = data["call_id"].orEmpty()
        val registration = data["registration_id"]
        val fallback = data["title"]?.trim()?.take(100)?.takeIf { it.isNotEmpty() } ?: getString(R.string.app_name)
        val video = data["call_type"] == "video"
        val group = data["type"] == "group_call"
        val groupId = if (group) data["group_id"] ?: return else null
        val peer = if (group) "group:$groupId:${data["membership_id"] ?: return}" else data["caller_id"]
        val title = if (group) RingAction.groupName(this, registration, peer) ?: fallback else fallback
        val ring = RingAction.read(this, callId, registration, data["ring_key"], title, peer, video,
            if (group) data["ring_id"] ?: return else null, groupId)
        if (group && ring == null) return
        val eligible = ring != null && Build.VERSION.SDK_INT >= 26 &&
            checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED
        val silent = MainActivity.isAppForeground
        if (silent && !eligible) return
        val window = P2PCallPlugin.rings(this)
        window.post(callId, silent, deadline, valid = {
            SystemClock.elapsedRealtime() < deadline && (registration.isNullOrBlank() || RingAction.isBound(this, registration))
        }) {
            val posted = RingWindow.alert(eligible, silent) { callStyle ->
                val notification = buildIncomingCall(callId, title, data["body"].orEmpty(), video, deadline, ring, callStyle, silent)
                getSystemService(NotificationManager::class.java).notify(CALL_NOTIFICATION_ID, notification)
            }
            if (!posted) android.util.Log.w("MqviTelecom", "Incoming notification refused")
            if (eligible && ring != null) {
                val app = applicationContext
                Handler(Looper.getMainLooper()).post {
                    if (window.current.value == callId) VoiceHost.get(app).ring(ring, title, video, deadline)
                }
            }
        }
    }

    private fun buildIncomingCall(callId: String, title: String, body: String, isVideo: Boolean,
                                  deadline: Long, ring: RingAction?, callStyle: Boolean, silent: Boolean): Notification {
        ensureCallChannel()

        val open = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pi = PendingIntent.getActivity(
            this,
            callId.hashCode(),
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notification = NotificationCompat.Builder(this, CALLS_CHANNEL)
            .setSmallIcon(if (isVideo) R.drawable.ic_call_video else android.R.drawable.sym_call_incoming)
            .setContentTitle(title)
            .setContentText(body)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setOngoing(true)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .addExtras(android.os.Bundle().apply {
                putString("call_id", callId)
                putLong("deadline", deadline)
            })
            .apply {
                if (silent) setSilent(true)
                if (ring != null && callStyle) {
                    val caller = Person.Builder().setName(title).setImportant(true).build()
                    setStyle(NotificationCompat.CallStyle.forIncomingCall(
                        caller, ring.intent(this@MqviMessagingService, false),
                        ring.intent(this@MqviMessagingService, true, isVideo),
                    ).setIsVideo(isVideo))
                    addPerson(caller)
                    // Android chooses full screen or heads-up based on lock state and
                    // special access. This intent only displays the invitation.
                    setFullScreenIntent(ring.incoming(this@MqviMessagingService, isVideo, deadline), true)
                } else if (ring != null) {
                    val content = incomingCallView(title, body, ring, isVideo)
                    setStyle(NotificationCompat.DecoratedCustomViewStyle())
                    setCustomContentView(content)
                    setCustomHeadsUpContentView(content)
                    setCustomBigContentView(content)
                }
            }
            .setTimeoutAfter((deadline - SystemClock.elapsedRealtime()).coerceAtLeast(1L))
            .build()
        // Loop the ringtone until the user taps/dismisses (or the timeout cancels it).
        if (!silent) notification.flags = notification.flags or Notification.FLAG_INSISTENT

        return notification
    }

    private fun incomingCallView(title: String, body: String, ring: RingAction, isVideo: Boolean): RemoteViews {
        val view = RemoteViews(packageName, R.layout.notification_incoming_call)
        view.setTextViewText(R.id.incoming_caller, title)
        view.setTextViewText(R.id.incoming_call_type, body)
        view.setOnClickPendingIntent(R.id.incoming_decline, ring.intent(this, false))
        if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) ==
            android.content.pm.PackageManager.PERMISSION_GRANTED) {
            if (isVideo) {
                view.setImageViewResource(R.id.incoming_answer, R.drawable.mqvi_ic_call_answer_video)
                view.setContentDescription(R.id.incoming_answer, getString(R.string.answer_video_call))
            }
            view.setOnClickPendingIntent(R.id.incoming_answer, ring.intent(this, answer = true, video = isVideo))
        } else {
            view.setViewVisibility(R.id.incoming_answer, View.GONE)
        }
        return view
    }

    // Fresh channel id (a prior build created "incoming_call" silent, and channel
    // settings are immutable once created) so the ringtone sound + vibration apply.
    private fun ensureCallChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CALLS_CHANNEL) != null) return
        val channel = NotificationChannel(
            CALLS_CHANNEL,
            "Incoming Calls",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "Incoming call ringing"
            setSound(
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build(),
            )
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000)
        }
        nm.createNotificationChannel(channel)
    }

    companion object {
        private const val CALLS_CHANNEL = "incoming_call_alert"
        // Also cancelled by P2PCallPlugin, from silenceAndroidCallRing() when the in-app overlay
        // mounts. NOT from MainActivity.onResume: on a cold start that fires before the WebView
        // has the call, silencing the very ring the user opened the app to answer.
        const val CALL_NOTIFICATION_ID = 42
    }
}
