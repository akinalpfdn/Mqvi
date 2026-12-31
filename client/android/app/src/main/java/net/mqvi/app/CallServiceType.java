package net.mqvi.app;

import static android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
import static android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
import static android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL;

import java.util.Objects;

/**
 * What the call's service is to Android, and what it has yet to become. It goes by what Android gave, never by what was
 * asked for or allowed: a microphone that was not taken is lost as soon as the app leaves the screen.
 */
final class CallServiceType {
    private String id;
    private int held;
    private boolean isRunning;
    private String waitingId;

    /**
     * Android refuses the microphone type to an app without its permission. The call goes on as a phone call then, which
     * needs none: the user hears, and is heard once the permission is there. A system call that is without the microphone
     * asks for it on the screen alone, where Android gives it.
     */
    int wanted(String callId, boolean telecom, boolean foreground, boolean microphone, boolean camera) {
        boolean waitsForScreen = telecom && callId.equals(waitingId) && !foreground;
        int type = telecom || !microphone ? FOREGROUND_SERVICE_TYPE_PHONE_CALL : 0;
        if (microphone && !waitsForScreen) type |= FOREGROUND_SERVICE_TYPE_MICROPHONE;
        if (camera) type |= FOREGROUND_SERVICE_TYPE_CAMERA;
        return type;
    }

    boolean holds(String callId, int wanted) {
        return isRunning && held == wanted && Objects.equals(id, callId);
    }

    void took(String callId, int used) {
        isRunning = true;
        id = callId;
        held = used;
        waitingId = (used & FOREGROUND_SERVICE_TYPE_MICROPHONE) == 0 ? callId : null;
    }
}
