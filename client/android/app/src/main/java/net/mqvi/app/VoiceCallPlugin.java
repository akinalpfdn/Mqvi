package net.mqvi.app;

import android.content.Intent;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Capacitor plugin to start/stop the VoiceCallService foreground service.
 * Called from JS when user joins/leaves a voice channel.
 */
@CapacitorPlugin(name = "VoiceCallService")
public class VoiceCallPlugin extends Plugin {

    @PluginMethod()
    public void start(PluginCall call) {
        Intent intent = new Intent(getContext(), VoiceCallService.class);
        androidx.core.content.ContextCompat.startForegroundService(getContext(), intent);
        call.resolve();
    }

    @PluginMethod()
    public void stop(PluginCall call) {
        stopService();
        call.resolve();
    }

    /**
     * A DM can outlive the activity and is released by VoiceHost instead.
     */
    @Override
    protected void handleOnDestroy() {
        stopService();
        super.handleOnDestroy();
    }

    private void stopService() {
        if (net.mqvi.app.voice.VoiceHost.Companion.get(getContext()).getOngoingId() != null) return;
        if (VoiceCallService.isStopPending()) return;
        getContext().stopService(new Intent(getContext(), VoiceCallService.class));
    }
}
