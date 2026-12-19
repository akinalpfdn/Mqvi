package net.mqvi.app.voice

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ResultReceiver
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.core.content.ContextCompat
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import net.mqvi.app.MainActivity
import net.mqvi.app.VoiceCallService

/** Only private call activities may cover the lock screen. Never unlock the device. */
internal fun Activity.showCallWhenLocked() {
    if (Build.VERSION.SDK_INT >= 27) {
        setShowWhenLocked(true)
        setTurnScreenOn(true)
    } else {
        @Suppress("DEPRECATION")
        window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
            WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
    }
}

/** Neutral window while the native service joins. */
class AnswerCallActivity : ComponentActivity() {
    companion object {
        const val EXTRA_RESULT = "net.mqvi.app.ANSWER_RESULT"
    }

    private val attempt by lazy { ViewModelProvider(this)[Attempt::class.java] }
    private var waiting: Job? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (RingAction.read(this, intent) == null || (savedInstanceState != null && !attempt.started)) {
            finish()
            return
        }
        showCallWhenLocked()
        if (!attempt.started) CallLoadingView.restart()
        setContentView(CallLoadingView(this))
    }

    override fun onResume() {
        super.onResume()
        if (isFinishing) return
        val id = intent.data?.schemeSpecificPart ?: return finish()
        waiting = lifecycleScope.launch {
            val open = attempt.awaitCall(id, { VoiceHost.get(applicationContext).owner?.callId }, ::dispatch)
            if (!isFinishing && open) {
                // Never forward the one-use key or the incoming overlay flag to Capacitor.
                startActivity(Intent(this@AnswerCallActivity, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION))
            }
            finish()
        }
    }

    override fun onPause() {
        // Leaving this window cancels navigation, not the service's answer.
        waiting?.cancel()
        super.onPause()
    }

    private fun dispatch(attempt: Attempt) {
        val receiver = object : ResultReceiver(Handler(Looper.getMainLooper())) {
            override fun onReceiveResult(code: Int, data: Bundle?) {
                attempt.complete(code == Activity.RESULT_OK)
            }
        }
        val command = Intent(intent).setClass(this, VoiceCallService::class.java)
            .setFlags(0).putExtra(EXTRA_RESULT, receiver)
        try {
            ContextCompat.startForegroundService(this, command)
        } catch (_: IllegalStateException) {
            attempt.complete(false)
        } catch (_: SecurityException) {
            attempt.complete(false)
        }
    }

    // The service can finish during rotation. Retain only its result across windows.
    class Attempt : ViewModel() {
        var started = false
            private set
        private val approved = CompletableDeferred<Boolean>()

        fun complete(success: Boolean) {
            approved.complete(success)
        }

        suspend fun awaitCall(id: String, activeId: () -> String?, start: (Attempt) -> Unit): Boolean {
            if (!started) {
                started = true
                start(this)
            }
            // Only dismiss this window on timeout. The service owns the media.
            return withTimeoutOrNull(30_000) { approved.await() } == true && activeId() == id
        }
    }
}
