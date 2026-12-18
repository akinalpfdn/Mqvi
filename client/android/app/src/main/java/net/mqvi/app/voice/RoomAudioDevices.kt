package net.mqvi.app.voice

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import androidx.annotation.RequiresApi
import com.twilio.audioswitch.AudioDevice
import io.livekit.android.audio.AudioSwitchHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import net.mqvi.app.voice.AudioRoute.Kind
import java.security.MessageDigest

/** Observe the room's existing switch. LiveKit alone manages focus, SCO and communication mode. */
internal class RoomAudioDevices(
    private val app: Context,
    private val handler: AudioSwitchHandler,
    private val scope: CoroutineScope,
) : AudioRoute.Port {
    private val manager = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private lateinit var listener: (List<AudioDevice>, AudioDevice?) -> Unit
    private var stopObserving: (() -> Unit)? = null

    override fun start(refresh: () -> Unit) {
        listener = { _, _ -> scope.launch { refresh() } }
        handler.registerAudioDeviceChangeListener(listener)
        if (Build.VERSION.SDK_INT >= 31) {
            // The SDK's selection can precede or outlive a rejected platform device change.
            stopObserving = runCatching { observeOutput(refresh) }.getOrNull()
        }
    }

    @RequiresApi(31)
    private fun observeOutput(refresh: () -> Unit): () -> Unit {
        val observer = AudioManager.OnCommunicationDeviceChangedListener { refresh() }
        manager.addOnCommunicationDeviceChangedListener(app.mainExecutor, observer)
        return { manager.removeOnCommunicationDeviceChangedListener(observer) }
    }

    override fun stop() {
        handler.unregisterAudioDeviceChangeListener(listener)
        runCatching { stopObserving?.invoke() }
        stopObserving = null
    }

    override fun prefer(kind: Kind?, retry: Boolean) {
        val order = Kind.entries.sortedBy { it != kind }.map {
            when (it) {
                Kind.BLUETOOTH -> AudioDevice.BluetoothHeadset::class.java
                Kind.WIRED -> AudioDevice.WiredHeadset::class.java
                Kind.SPEAKER -> AudioDevice.Speakerphone::class.java
                Kind.EARPIECE -> AudioDevice.Earpiece::class.java
            }
        }
        if (retry) {
            // AudioSwitch 039a35ae caches the selected class even if Android
            // rejected it. Clear it and rescan on the same handler. The SDK
            // compares lists BEFORE appending omitted classes, so omitting
            // only the last class forces a rescan with the exact same order.
            handler.selectDevice(null)
            handler.preferredDeviceList = order.dropLast(1)
        } else {
            handler.preferredDeviceList = if (kind == null) null else order
        }
    }

    override fun read(): AudioRoute.Reading {
        val devices = handler.availableAudioDevices.mapNotNull { device ->
            val kind = device.kind() ?: return@mapNotNull null
            if (kind == Kind.BLUETOOTH) bluetooth(manager, device.name) else AudioRoute.Device(kind)
        }
        if (Build.VERSION.SDK_INT >= 31) {
            val current = runCatching { manager.communicationDevice }.getOrNull()
            val kind = current?.kind()
            val key = if (current != null && kind == Kind.BLUETOOTH) {
                runCatching { bluetoothKey(current.address) }.getOrNull()
            } else null
            return AudioRoute.Reading(devices, kind, key)
        }
        val selected = handler.selectedAudioDevice?.kind()
        val key = devices.singleOrNull { it.kind == selected }?.key
        return AudioRoute.Reading(devices, selected, key)
    }

    private fun AudioDevice.kind(): Kind? = when (this) {
        is AudioDevice.BluetoothHeadset -> Kind.BLUETOOTH
        is AudioDevice.WiredHeadset -> Kind.WIRED
        is AudioDevice.Earpiece -> Kind.EARPIECE
        is AudioDevice.Speakerphone -> Kind.SPEAKER
        else -> null
    }

    companion object {
        fun bluetooth(manager: AudioManager, label: String): AudioRoute.Device {
            val key = if (Build.VERSION.SDK_INT >= 28) runCatching {
                val outputs = if (Build.VERSION.SDK_INT >= 31) manager.availableCommunicationDevices
                    else manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).toList()
                // Android 12+ AudioSwitch resolves the endpoint by productName. Ambiguous
                // or masked identities can be used for this connection only.
                val matches = outputs.filter {
                    if (Build.VERSION.SDK_INT >= 31) it.kind() == Kind.BLUETOOTH && it.productName.toString() == label
                    else it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                }
                matches.singleOrNull()?.address?.let(::bluetoothKey)
            }.getOrNull() else null
            val name = label.trim().take(100).takeIf { it.isNotEmpty() && !address.matches(it) }
            return AudioRoute.Device(Kind.BLUETOOTH, name, key)
        }

        private fun AudioDeviceInfo.kind(): Kind? = when (type) {
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
            AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER -> Kind.BLUETOOTH
            AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
            AudioDeviceInfo.TYPE_USB_HEADSET -> Kind.WIRED
            AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> Kind.EARPIECE
            AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> Kind.SPEAKER
            else -> null
        }

        private val address = Regex("([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}")

        fun bluetoothKey(value: String): String? {
            val normalized = value.uppercase()
            if (!address.matches(normalized) || normalized == "00:00:00:00:00:00" ||
                normalized == "02:00:00:00:00:00" || normalized == "FF:FF:FF:FF:FF:FF") return null
            return MessageDigest.getInstance("SHA-256").digest(normalized.toByteArray())
                .joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }
        }
    }
}
