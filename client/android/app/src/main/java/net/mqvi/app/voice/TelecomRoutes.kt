package net.mqvi.app.voice

import android.media.AudioManager
import androidx.annotation.RequiresApi
import androidx.core.telecom.CallControlScope
import androidx.core.telecom.CallEndpointCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import net.mqvi.app.voice.AudioRoute.Kind

/** Telecom owns communication mode and Bluetooth during a registered DM call.
 * Collect once per call. A LiveKit rejoin can detach and reattach the same port. */
@RequiresApi(26)
internal class TelecomRoutes(
    private val manager: AudioManager,
    private val control: CallControlScope,
    private val scope: CoroutineScope,
) : AudioRoute.CallPort {
    override var followSystem = false
    private var available = emptyList<CallEndpointCompat>()
    private var current: CallEndpointCompat? = null
    private var changed: (() -> Unit)? = null
    private var switch: Job? = null

    fun observe() {
        scope.launch {
            control.availableEndpoints.collect {
                available = it
                changed?.invoke()
            }
        }
        scope.launch {
            control.currentCallEndpoint.collect {
                current = it
                changed?.invoke()
            }
        }
    }

    override fun start(refresh: () -> Unit) { changed = refresh }
    override fun stop() {
        changed = null
        switch?.cancel()
    }

    // The shared picker exposes one route per kind. Prefer the active endpoint
    // if Android reports multiple headsets. Never persist a Telecom session UUID.
    private fun endpoints(): Map<Kind, CallEndpointCompat> {
        val choices = mutableMapOf<Kind, CallEndpointCompat>()
        for (endpoint in available) {
            val kind = endpoint.kind() ?: continue
            if (kind !in choices || endpoint.identifier == current?.identifier) choices[kind] = endpoint
        }
        return choices
    }

    override fun read(): AudioRoute.Reading {
        val devices = endpoints().map { (kind, endpoint) ->
            if (kind == Kind.BLUETOOTH) RoomAudioDevices.bluetooth(manager, endpoint.name.toString())
            else AudioRoute.Device(kind)
        }
        val active = current
        val key = if (active?.kind() == Kind.BLUETOOTH) {
            RoomAudioDevices.bluetooth(manager, active.name.toString()).key
        } else null
        return AudioRoute.Reading(devices, active?.kind(), key)
    }

    override fun prefer(kind: Kind?, retry: Boolean) {
        val options = endpoints()
        val target = if (kind == null) {
            // Leave a hot-unplug fallback to Telecom. An explicit Automatic
            // selection uses the same order as the channel picker.
            if (!retry) return
            options.minByOrNull { it.key.ordinal }?.value ?: return
        } else checkNotNull(options[kind]) // The initial endpoint list can arrive after attach.
        switch?.cancel()
        if (target.identifier == current?.identifier) return
        switch = scope.launch {
            try {
                // AudioRoute confirms via currentCallEndpoint, never the request result.
                control.requestEndpointChange(target)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // The picker times out without changing the saved choice.
            }
        }
    }

    private fun CallEndpointCompat.kind() = when (type) {
        CallEndpointCompat.TYPE_EARPIECE -> Kind.EARPIECE
        CallEndpointCompat.TYPE_SPEAKER -> Kind.SPEAKER
        CallEndpointCompat.TYPE_WIRED_HEADSET -> Kind.WIRED
        CallEndpointCompat.TYPE_BLUETOOTH -> Kind.BLUETOOTH
        else -> null
    }
}
