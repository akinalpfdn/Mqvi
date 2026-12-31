package net.mqvi.app;

import static android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
import static android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
import static android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.junit.Test;

public class VoiceCallServiceTest {
    private static final int BOTH = FOREGROUND_SERVICE_TYPE_PHONE_CALL | FOREGROUND_SERVICE_TYPE_MICROPHONE;

    @Test public void withoutTheMicrophoneThePhoneCallAloneKeepsTheService() {
        // telecom, away from the screen after a denial, microphone, camera
        assertEquals(FOREGROUND_SERVICE_TYPE_PHONE_CALL, VoiceCallService.types(false, false, false, false));
        assertEquals(FOREGROUND_SERVICE_TYPE_PHONE_CALL, VoiceCallService.types(true, false, false, false));
        assertEquals(FOREGROUND_SERVICE_TYPE_PHONE_CALL | FOREGROUND_SERVICE_TYPE_CAMERA, VoiceCallService.types(false, false, false, true));
    }

    @Test public void withTheMicrophoneNothingChanges() {
        assertEquals(FOREGROUND_SERVICE_TYPE_MICROPHONE, VoiceCallService.types(false, false, true, false));
        assertEquals(BOTH, VoiceCallService.types(true, false, true, false));
        assertEquals(FOREGROUND_SERVICE_TYPE_PHONE_CALL, VoiceCallService.types(true, true, true, false));
        assertEquals(BOTH | FOREGROUND_SERVICE_TYPE_CAMERA, VoiceCallService.types(true, false, true, true));
    }

    @Test public void lockedSystemAnswerCanUseTelecomAfterMicServiceDenial() {
        List<Integer> attempts = new ArrayList<>();
        int used = VoiceCallService.promote(BOTH, true, type -> {
            attempts.add(type);
            if (type == BOTH) throw new SecurityException();
        });
        assertEquals(FOREGROUND_SERVICE_TYPE_PHONE_CALL, used);
        assertEquals(Arrays.asList(BOTH, FOREGROUND_SERVICE_TYPE_PHONE_CALL), attempts);
    }

    @Test public void ordinaryCallsAndCameraRequestsKeepTheirRequirements() {
        List<Integer> attempts = new ArrayList<>();
        for (int requested : new int[]{FOREGROUND_SERVICE_TYPE_MICROPHONE, BOTH, BOTH | FOREGROUND_SERVICE_TYPE_CAMERA}) {
            assertThrows(SecurityException.class, () -> VoiceCallService.promote(requested, requested != BOTH, type -> {
                attempts.add(type);
                throw new SecurityException();
            }));
        }
        assertEquals(Arrays.asList(FOREGROUND_SERVICE_TYPE_MICROPHONE, BOTH, BOTH | FOREGROUND_SERVICE_TYPE_CAMERA), attempts);
    }

    @Test public void systemDenialIsTerminalAndNormalPromotionIsNotRepeated() {
        List<Integer> attempts = new ArrayList<>();
        assertEquals(BOTH, VoiceCallService.promote(BOTH, true, attempts::add));
        assertThrows(SecurityException.class, () -> VoiceCallService.promote(BOTH, true, type -> {
            attempts.add(type);
            throw new SecurityException();
        }));
        assertEquals(Arrays.asList(BOTH, BOTH, FOREGROUND_SERVICE_TYPE_PHONE_CALL), attempts);
    }
}
