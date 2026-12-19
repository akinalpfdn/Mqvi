package net.mqvi.app.voice

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.launch
import net.mqvi.app.P2PCallPlugin

class VoiceActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val host = VoiceHost.get(context)
        when (intent.action) {
            RingAction.END -> intent.data?.schemeSpecificPart?.let { host.end(it) }
            RingAction.DECLINE -> {
                val ring = RingAction.read(context,intent) ?: return
                if (!P2PCallPlugin.declineNotification(context, ring.id)) return
                VoiceHost.onRingCancelled(ring.id)
                val done = goAsync()
                val app = context.applicationContext
                host.scope.launch {
                    try { ring.respond(app,false) } finally { done.finish() }
                }
            }
        }
    }
}
