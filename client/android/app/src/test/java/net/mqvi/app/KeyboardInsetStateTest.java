package net.mqvi.app;

import static net.mqvi.app.KeyboardInsetState.UNCHANGED;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import org.junit.Test;

public class KeyboardInsetStateTest {
    private final KeyboardInsetState<Object> state = new KeyboardInsetState<>();

    @Test public void nonAnimatedHideClearsTheLastShownHeight() {
        Object show = new Object();
        state.prepare(show);
        assertEquals(UNCHANGED, state.apply(true, 1027, 45));
        assertTrue(state.finish(show));
        assertEquals(982, state.apply(true, 1027, 45));
        assertEquals(0, state.apply(false, 0, 45));
        assertEquals(UNCHANGED, state.apply(false, 0, 45));
    }

    @Test public void hiddenKeyboardWithOldFrameReservesNothing() {
        assertEquals(982, state.apply(true, 1027, 45));
        assertEquals(0, state.apply(false, 1027, 45));
    }

    @Test public void reversalRejectsLateFramesAndStillSettlesAtThePreviousHeight() {
        assertEquals(982, state.apply(true, 1027, 45));
        Object hide = new Object(), show = new Object();
        state.prepare(hide);
        state.prepare(show);
        assertFalse(state.owns(hide));
        assertFalse(state.finish(hide));
        assertEquals(UNCHANGED, state.apply(false, 0, 45));
        assertTrue(state.finish(show));
        assertEquals(982, state.apply(true, 1027, 45));
    }
}
