package net.mqvi.app;

import static android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
import static android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
import static android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class CallServiceTypeTest {
    private static final int PHONE = FOREGROUND_SERVICE_TYPE_PHONE_CALL;
    private static final int MIC = FOREGROUND_SERVICE_TYPE_MICROPHONE;
    private static final int CAMERA = FOREGROUND_SERVICE_TYPE_CAMERA;
    private final CallServiceType type = new CallServiceType();

    /** One look at the call, as the service takes it: what Android was asked for, or 0 when nothing had to change. */
    private int look(String id, boolean telecom, boolean foreground, boolean microphone, boolean camera, boolean refuses) {
        int wanted = type.wanted(id, telecom, foreground, microphone, camera);
        if (type.holds(id, wanted)) return 0;
        type.took(id, refuses ? wanted & ~MIC : wanted);
        return wanted;
    }

    @Test public void aHeadsetAnswerTakesTheMicrophoneAllowedLaterOnceTheAppIsOnTheScreen() {
        assertEquals(PHONE, look("a", true, false, false, false, false));
        // Android tells of the permission a moment before the app counts as on the screen.
        assertEquals(0, look("a", true, false, true, false, false));
        assertEquals(PHONE | MIC, look("a", true, true, true, false, false));
        assertEquals(0, look("a", true, false, true, false, false));
    }

    @Test public void aLockedAnswerThatWasRefusedTheMicrophoneTriesAgainOnTheScreenAlone() {
        assertEquals(PHONE | MIC, look("a", true, false, true, false, true));
        assertEquals(0, look("a", true, false, true, false, false));
        assertEquals(PHONE | MIC, look("a", true, true, true, false, true));
        assertEquals(PHONE | MIC, look("a", true, true, true, false, false));
        assertEquals(0, look("a", true, true, true, false, false));
    }

    @Test public void withoutThePermissionThePhoneCallAloneKeepsTheService() {
        assertEquals(PHONE, look("a", false, true, false, false, false));
        assertEquals(PHONE | CAMERA, look("a", false, true, false, true, false));
        assertEquals(MIC | CAMERA, look("a", false, true, true, true, false));
    }

    @Test public void withThePermissionNothingChanges() {
        assertEquals(MIC, look(null, false, true, true, false, false));
        assertEquals(0, look(null, false, false, true, false, false));
        assertEquals(PHONE | MIC, look("b", true, false, true, false, false));
        assertEquals(PHONE | MIC | CAMERA, look("b", true, false, true, true, false));
        assertEquals(PHONE | MIC, look("b", true, false, true, false, false));
    }

    @Test public void theNextCallStartsAnew() {
        look("a", true, false, false, false, false);
        assertEquals(PHONE | MIC, look("b", true, false, true, false, false));
        int same = type.wanted("c", true, false, true, false);
        assertFalse(type.holds("c", same));
        assertTrue(type.holds("b", same));
    }
}
