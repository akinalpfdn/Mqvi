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
        getContext().startForegroundService(intent);
        call.resolve();
    }

    @PluginMethod()
    public void stop(PluginCall call) {
        stopService();
        call.resolve();
    }

    /**
     * The activity going away ends every call with it (NativeVoicePlugin and NativeP2PCallPlugin
     * tear theirs down in handleOnDestroy), and the page that would stop this service is gone.
     */
    @Override
    protected void handleOnDestroy() {
        stopService();
        super.handleOnDestroy();
    }

    private void stopService() {
        getContext().stopService(new Intent(getContext(), VoiceCallService.class));
    }
}
