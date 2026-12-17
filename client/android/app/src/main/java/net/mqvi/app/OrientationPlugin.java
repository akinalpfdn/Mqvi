package net.mqvi.app;

import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.MultiWindowModeChangedInfo;
import androidx.core.util.Consumer;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Only a full-screen phone follows the portrait / cinema convention. */
@CapacitorPlugin(name = "Orientation")
public class OrientationPlugin extends Plugin {
    private boolean cinema;
    private final Consumer<MultiWindowModeChangedInfo> windowChanged = info -> applyOrientation();

    static int orientation(int smallestWidthDp, boolean multiWindow, boolean cinema) {
        if (multiWindow || smallestWidthDp <= 0 || smallestWidthDp >= 600) {
            return ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
        }
        return cinema ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
    }

    private void applyOrientation() {
        AppCompatActivity activity = getActivity();
        if (activity.isFinishing() || activity.isDestroyed()) return;
        int requested = orientation(activity.getResources().getConfiguration().smallestScreenWidthDp,
            activity.isInMultiWindowMode() || activity.isInPictureInPictureMode(), cinema);
        if (activity.getRequestedOrientation() != requested) activity.setRequestedOrientation(requested);
    }

    @Override public void load() {
        getActivity().addOnMultiWindowModeChangedListener(windowChanged);
        applyOrientation();
    }

    @Override protected void handleOnConfigurationChanged(Configuration config) {
        // Unfolding a phone can change its size class without recreating the activity.
        applyOrientation();
    }

    @Override protected void handleOnDestroy() {
        getActivity().removeOnMultiWindowModeChangedListener(windowChanged);
    }

    private void setCinema(boolean enabled, PluginCall call) {
        getActivity().runOnUiThread(() -> {
            cinema = enabled;
            applyOrientation();
            call.resolve();
        });
    }

    @PluginMethod public void lockLandscape(PluginCall call) {
        setCinema(true, call);
    }

    @PluginMethod public void restoreDefault(PluginCall call) {
        setCinema(false, call);
    }
}
