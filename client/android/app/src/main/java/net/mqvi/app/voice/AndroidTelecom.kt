package net.mqvi.app.voice

import android.content.Context
import android.media.AudioManager
import android.net.Uri
import android.telecom.DisconnectCause
import androidx.annotation.RequiresApi
import androidx.core.telecom.CallAttributesCompat
import androidx.core.telecom.CallControlResult
import androidx.core.telecom.CallsManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

@RequiresApi(26)
internal class AndroidTelecom(private val app: Context) : DirectCalls.Platform {
    private val manager by lazy {
        CallsManager(app).apply {
            registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE or CallsManager.CAPABILITY_SUPPORTS_VIDEO_CALLING)
        }
    }

    override suspend fun register(call: DirectCalls.Call, events: DirectCalls.Events) = coroutineScope {
        val type = if (call.video) CallAttributesCompat.CALL_TYPE_VIDEO_CALL else CallAttributesCompat.CALL_TYPE_AUDIO_CALL
        val attributes = CallAttributesCompat(
            displayName = call.name.ifBlank { app.getString(net.mqvi.app.R.string.app_name) }.take(100),
            address = Uri.fromParts("sip", call.id, null),
            direction = if (call.caller) CallAttributesCompat.DIRECTION_OUTGOING else CallAttributesCompat.DIRECTION_INCOMING,
            callType = type,
        )
        var held = false
        var muted = false
        var answered = false
        val observers = CoroutineScope(coroutineContext + Job(coroutineContext[Job]))
        try {
            manager.addCall(attributes,
                onAnswer = {
                    check(events.answer()) { "Call no longer available" }
                    answered = true
                },
                onDisconnect = { cause ->
                    events.disconnected(cause.code == DisconnectCause.REJECTED || cause.code == DisconnectCause.LOCAL)
                },
                onSetActive = { held = false; events.audio(held, muted) },
                onSetInactive = { held = true; events.audio(held, muted) },
            ) {
                val control = this
                val port = TelecomRoutes(app.getSystemService(AudioManager::class.java), control, observers)
                port.observe()
                observers.launch {
                    control.isMuted.collect {
                        muted = it
                        events.audio(held, muted)
                    }
                }
                events.ready(object : DirectCalls.Control {
                    override val routes = port
                    override suspend fun activate(): Boolean {
                        if (answered) return true
                        val result = withTimeoutOrNull(5000) {
                            if (call.caller) control.setActive() else control.answer(type)
                        }
                        return answered || result is CallControlResult.Success
                    }

                    override suspend fun disconnect() {
                        control.disconnect(DisconnectCause(DisconnectCause.LOCAL))
                    }
                })
            }
        } finally {
            observers.cancel()
        }
    }
}
