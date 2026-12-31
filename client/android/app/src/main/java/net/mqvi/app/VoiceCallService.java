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
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;
import java.util.function.IntConsumer;

/**
 * Foreground service that keeps voice/video calls alive when the app is backgrounded.
 * Android kills background audio after ~1 minute without a foreground service.
 *
 * Started from JS via Capacitor plugin when user joins a voice channel,
 * stopped when user leaves.
 */
public class VoiceCallService extends Service {
    public static final String SYSTEM_ANSWER = "net.mqvi.app.SYSTEM_ANSWER";

    private static final String CHANNEL_ID = "mqvi_voice_call";
    private static final int NOTIFICATION_ID = 1;

    private static VoiceCallService current;
    private static volatile Runnable pendingStop;
    private int lastStartId;
    private VoiceHost host;
    private String shownId;
    private String systemId;
    private boolean showingCamera;
    private boolean showingMicrophone;
    private String delegatedId;

    private void trace(String step) {
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            Log.d("MqviTelecom", step);
        }
    }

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
        String system = intent == null ? null : intent.getStringExtra(SYSTEM_ANSWER);
        if (system != null && system.equals(host.getOngoingId())) {
            systemId = system;
            trace("system answer received");
        }
        boolean video = RingAction.ANSWER_VIDEO.equals(action);
        boolean answer = video || RingAction.ANSWER.equals(action);
        ResultReceiver result = answer ? IntentCompat.getParcelableExtra(
            intent, AnswerCallActivity.EXTRA_RESULT, ResultReceiver.class) : null;
        if (!update(true)) {
            if (system != null && system.equals(systemId)) host.end(system);
            if (result != null) result.send(Activity.RESULT_CANCELED, null);
            stopSelf(startId);
        } else if (system != null) {
            if (system.equals(systemId)) host.answerFromSystem(system);
            if (host.getOngoingId() == null && !host.getEngine().getHasRoom()) stopSelf(startId);
        } else if (answer) {
            RingAction ring = RingAction.Companion.read(this, intent);
            if (ring != null && host.getOngoingId() == null &&
                P2PCallPlugin.Companion.takeNotification(this, ring.getId())) {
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

    // A Telecom answer may arrive while the screen is locked. A microphone FGS
    // requires while-in-use eligibility even when Telecom already owns the call.
    // Only that system call may use phoneCall alone. Never drop a camera request.
    static int promote(int requested, boolean telecomAnswer, IntConsumer start) {
        try {
            start.accept(requested);
            return requested;
        } catch (SecurityException denied) {
            if (!telecomAnswer || requested != (ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL |
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)) throw denied;
            start.accept(ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL);
            return ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL;
        }
    }

    /**
     * Android refuses the microphone type to an app without its permission. The call goes on as a phone call then, which
     * needs none: the user hears, and is heard once the permission is there. waitsForScreen: refused while locked before.
     */
    static int types(boolean telecom, boolean waitsForScreen, boolean microphone, boolean camera) {
        int type = telecom || !microphone ? ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL : 0;
        if (microphone && !waitsForScreen) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
        if (camera) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
        return type;
    }

    private boolean update(boolean force) {
        String id = host.getOngoingId();
        boolean microphone = checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        RoomCameras.State state = host.getEngine().getCameras().getState();
        boolean camera = host.getStartingCamera() ||
            (state != null && state.getCameras().contains(state.getLocalId()));
        if (!force && camera == showingCamera && microphone == showingMicrophone &&
            java.util.Objects.equals(id, shownId)) return true;
        Notification notification = buildNotification(id);
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                boolean telecom = id != null && id.equals(systemId);
                boolean waitsForScreen = telecom && id.equals(delegatedId) && !MainActivity.isAppForeground;
                int type = types(telecom, waitsForScreen, microphone, camera);
                boolean allowDelegation = telecom && Build.VERSION.SDK_INT >= 34 && microphone;
                int used = promote(type, allowDelegation, requested ->
                    startForeground(NOTIFICATION_ID, notification, requested));
                if (used != type) trace("microphone service denied, phoneCall started");
                delegatedId = (used & ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE) == 0 ? id : null;
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            shownId = id;
            showingCamera = camera;
            showingMicrophone = microphone;
            return true;
        } catch (SecurityException | IllegalStateException denied) {
            trace("foreground failed: " + denied.getClass().getSimpleName());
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
            .setContentTitle(id == null ? getString(R.string.app_name) : host.getPeerName())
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
                    .setName(host.getPeerName()).build();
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
