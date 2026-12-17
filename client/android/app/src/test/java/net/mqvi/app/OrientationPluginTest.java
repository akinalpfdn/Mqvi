package net.mqvi.app;

import android.content.pm.ActivityInfo;
import org.junit.Test;
import static org.junit.Assert.assertEquals;

public class OrientationPluginTest {
    @Test public void onlyFullScreenPhonesRotateForCinema() {
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT, OrientationPlugin.orientation(360, false, false));
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE, OrientationPlugin.orientation(599, false, true));
        for (boolean cinema : new boolean[] {false, true}) {
            assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, OrientationPlugin.orientation(600, false, cinema));
            assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, OrientationPlugin.orientation(360, true, cinema));
            assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, OrientationPlugin.orientation(0, false, cinema));
        }
    }
}
