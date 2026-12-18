package net.mqvi.app;

import android.app.Notification;
import android.app.Activity;
import android.os.ResultReceiver;
import android.net.Uri;
import androidx.core.app.NotificationCompat;
import androidx.core.content.IntentCompat;
import net.mqvi.app.voice.AnswerCallActivity;
import net.mqvi.app.voice.RingAction;
import net.mqvi.app.voice.VoiceActionReceiver;
import net.mqvi.app.voice.VoiceHost;
import net.mqvi.app.voice.RoomCameras;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * Foreground service that keeps voice/video calls alive when the app is backgrounded.
 * Android kills background audio after ~1 minute without a foreground service.
 *
 * Started from JS via Capacitor plugin when user joins a voice channel,
 * stopped when user leaves.
 */
public class VoiceCallService extends Service {

    private static final String CHANNEL_ID = "mqvi_voice_call";
    private static final int NOTIFICATION_ID = 1;

    private static VoiceCallService current;
    private static volatile Runnable pendingStop;
    private int lastStartId;
    private VoiceHost host;
    private String shownId;
    private boolean showingCamera;

    public static boolean refresh() {
        return current != null && current.update(false);
    }

    public static boolean isStopPending() {
        return pendingStop != null;
    }

    /** Keep this service start alive for the disk attempt, even if the page detaches. */
    public static Runnable captureStop() {
        VoiceCallService service = current;
        if (service == null) return null;
        int startId = service.lastStartId;
        pendingStop = new Runnable() {
            @Override public void run() {
                if (pendingStop != this) return;
                pendingStop = null;
                if (service.host.getOngoingId() == null && !service.host.getEngine().getHasRoom()) {
                    service.stopSelfResult(startId);
                }
            }
        };
        return pendingStop;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        host = VoiceHost.Companion.get(this);
        if (Build.VERSION.SDK_INT >= 26) createNotificationChannel();
        current = this;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        pendingStop = null;
        lastStartId = startId;
        String action = intent == null ? null : intent.getAction();
        boolean video = RingAction.ANSWER_VIDEO.equals(action);
        boolean answer = video || RingAction.ANSWER.equals(action);
        ResultReceiver result = answer ? IntentCompat.getParcelableExtra(
            intent, AnswerCallActivity.EXTRA_RESULT, ResultReceiver.class) : null;
        if (!update(true)) {
            if (result != null) result.send(Activity.RESULT_CANCELED, null);
            stopSelf(startId);
        } else if (answer) {
            RingAction ring = RingAction.Companion.read(this, intent);
            if (ring != null && checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                P2PCallPlugin.Companion.cancelCallNotification(this, ring.getId());
                host.answer(ring, video, approved -> {
                    if (result != null) result.send(approved ? Activity.RESULT_OK : Activity.RESULT_CANCELED, null);
                });
            } else {
                if (result != null) result.send(Activity.RESULT_CANCELED, null);
                if (host.getOngoingId() == null && !host.getEngine().getHasRoom()) stopSelf(startId);
            }
        }
        // The call lives in this process and dies with it: a restarted service would only show a
        // notification for a call that no longer exists (measured after a crash, 2026-12-08).
        return START_NOT_STICKY;
    }

    private boolean update(boolean force) {
        String id = host.getOngoingId();
        RoomCameras.State state = host.getEngine().getCameras().getState();
        boolean camera = host.getStartingCamera() ||
            (state != null && state.getCameras().contains(state.getLocalId()));
        if (!force && camera == showingCamera && java.util.Objects.equals(id, shownId)) return true;
        Notification notification = buildNotification(id);
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                int type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                if (camera) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
                startForeground(NOTIFICATION_ID, notification, type);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            shownId = id;
            showingCamera = camera;
            return true;
        } catch (SecurityException denied) {
            return false;
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        pendingStop = null;
        current = null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @androidx.annotation.RequiresApi(26)
    private void createNotificationChannel() {
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "Voice Call",
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("Active voice call notification");
        channel.setShowBadge(false);

        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) {
            manager.createNotificationChannel(channel);
        }
    }

    private Notification buildNotification(String id) {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pendingIntent = PendingIntent.getActivity(
            this, 0, launchIntent, PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("mqvi")
            .setContentText(getString(R.string.active_call))
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentIntent(pendingIntent)
            .setOngoing(true);
        if (id != null) {
            Intent end = new Intent(this, VoiceActionReceiver.class)
                .setAction(RingAction.END).setData(Uri.fromParts("mqvi-call", id, null));
            PendingIntent hangup = PendingIntent.getBroadcast(this, 0, end, PendingIntent.FLAG_IMMUTABLE);
            if (Build.VERSION.SDK_INT >= 26) {
                androidx.core.app.Person person = new androidx.core.app.Person.Builder()
                    .setName(getString(R.string.app_name)).build();
                builder.setStyle(NotificationCompat.CallStyle.forOngoingCall(person, hangup))
                    .setCategory(NotificationCompat.CATEGORY_CALL)
                    .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE);
            } else {
                builder.addAction(0, getString(R.string.end_call), hangup);
            }
        }
        return builder.build();
    }
}
