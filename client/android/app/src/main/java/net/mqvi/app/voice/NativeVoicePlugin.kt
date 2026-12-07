package net.mqvi.app.voice

import android.Manifest
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import net.mqvi.app.voice.dsp.NoiseReduction

/**
 * The page's side of VoiceEngine: the same methods and events as iOS's NativeVoice plugin
 * (client/src/utils/nativePlugins.ts), translated and nothing more.
 */
@CapacitorPlugin(name = "NativeVoice")
class NativeVoicePlugin : Plugin(), VoiceEngine.Listener {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var engine: VoiceEngine

    override fun load() {
        engine = VoiceEngine(context, this, scope)
    }

    @PluginMethod
    fun connect(call: PluginCall) {
        val url = call.getString("url")
        val token = call.getString("token")
        if (url.isNullOrEmpty() || token.isNullOrEmpty()) {
            call.reject("url and token are required")
            return
        }
        val isMuted = call.getBoolean("isMuted") ?: false
        val isDeafened = call.getBoolean("isDeafened") ?: false
        // The page asks for the mic before it joins (devicePermissions.ts); a mic it cannot open
        // must fail here rather than leave the call claiming to be live.
        if (!isMuted && !hasMicPermission()) {
            call.reject("Microphone permission not granted")
            return
        }
        scope.launch {
            try {
                engine.connect(url, token, isMuted, isDeafened)
                call.resolve(JSObject().put("connected", true))
            } catch (e: Exception) {
                call.reject("Failed to connect: ${e.message}")
            }
        }
    }

    @PluginMethod
    fun disconnect(call: PluginCall) {
        engine.disconnect()
        call.resolve(JSObject().put("disconnected", true))
    }

    @PluginMethod
    fun setMicEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled")
        if (enabled == null) {
            call.reject("enabled is required")
            return
        }
        if (enabled && !hasMicPermission()) {
            call.reject("Microphone permission not granted")
            return
        }
        scope.launch {
            try {
                engine.setMicEnabled(enabled)
                call.resolve(JSObject().put("micEnabled", enabled))
            } catch (e: Exception) {
                call.reject("Failed to set mic: ${e.message}")
            }
        }
    }

    @PluginMethod
    fun setDeafened(call: PluginCall) {
        val deafened = call.getBoolean("deafened")
        if (deafened == null) {
            call.reject("deafened is required")
            return
        }
        engine.setDeafened(deafened)
        call.resolve(JSObject().put("deafened", deafened))
    }

    /** Expects { microphone: { [identity]: gain }, screenShare: { [identity]: gain }, fallback: gain }. */
    @PluginMethod
    fun setRemoteVolumes(call: PluginCall) {
        engine.setRemoteVolumes(
            gains(call.getObject("microphone")),
            gains(call.getObject("screenShare")),
            call.getDouble("fallback") ?: 1.0,
        )
        call.resolve()
    }

    /** Expects { mode: "off" | "standard" | "strong", sensitivity: 0..100, inputVolume: 0..200 }. */
    @PluginMethod
    fun setAudioProcessing(call: PluginCall) {
        engine.setAudioProcessing(
            NoiseReduction.fromWire(call.getString("mode")),
            call.getInt("sensitivity") ?: 100,
            call.getInt("inputVolume") ?: 100,
        )
        call.resolve()
    }

    /** The ping shown in the user bar; { rtt: null } until the connection has one. */
    @PluginMethod
    fun getRtt(call: PluginCall) {
        engine.readRtt { rtt -> call.resolve(JSObject().put("rtt", rtt)) }
    }

    @PluginMethod
    fun isConnected(call: PluginCall) {
        call.resolve(JSObject().put("connected", engine.isConnected))
    }

    override fun onActiveSpeakers(identities: List<String>) {
        notifyListeners("nativeVoiceActiveSpeakers", JSObject().put("userIds", JSArray(identities)))
    }

    override fun onDisconnected(error: String) {
        notifyListeners("nativeVoiceDisconnected", JSObject().put("error", error))
    }

    override fun handleOnDestroy() {
        engine.close()
        scope.cancel()
        super.handleOnDestroy()
    }

    private fun hasMicPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun gains(obj: JSObject?): Map<String, Double> {
        if (obj == null) return emptyMap()
        val out = HashMap<String, Double>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val value = obj.opt(key)
            if (value is Number) out[key] = value.toDouble()
        }
        return out
    }
}
