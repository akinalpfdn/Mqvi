package net.mqvi.app.voice

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ResultReceiver
import android.os.SystemClock
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import net.mqvi.app.MainActivity
import net.mqvi.app.P2PCallPlugin
import net.mqvi.app.VoiceCallService

/** Only private call activities may cover the lock screen. None unlocks the device by itself. */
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

/**
 * Neutral window while the native service joins. Without the microphone permission it asks first, over the ringing: the
 * server hears of the answer only once the user has decided. Refused, the call is answered all the same, and is not heard.
 */
class AnswerCallActivity : ComponentActivity() {
    companion object {
        const val EXTRA_RESULT = "net.mqvi.app.ANSWER_RESULT"

        /**
         * What comes next. [asked]: here, for this call. [ongoing]: a headset or a car has answered it on this phone.
         * [canUnlock]: Android lets an app ask for that.
         */
        internal fun nextStep(started: Boolean, mic: MicAccess.Status, asked: Boolean, ringing: Boolean, ongoing: Boolean,
                              locked: Boolean, canUnlock: Boolean) = when {
            started || (mic == MicAccess.Status.GRANTED && !asked) -> Step.ANSWER
            // Answered or over during the unlock or the question.
            !ringing -> if (ongoing) Step.OPEN else Step.LEAVE
            // Refused for good, Android shows no question: nothing to unlock the phone for.
            asked || mic == MicAccess.Status.DENIED -> Step.ANSWER
            locked -> if (canUnlock) Step.UNLOCK else Step.ANSWER
            else -> Step.ASK
        }
    }

    internal enum class Step { UNLOCK, ASK, ANSWER, OPEN, LEAVE }

    private val attempt by lazy { ViewModelProvider(this)[Attempt::class.java] }
    private var waiting: Job? = null
    private val question = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        // onResume goes on from here.
        attempt.asking = false
        attempt.asked = true
    }

    private fun isAllowed(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val isKnown = attempt.started || attempt.asking || attempt.asked
        if (RingAction.read(this, intent) == null || (savedInstanceState != null && !isKnown)) {
            finish()
            return
        }
        showCallWhenLocked()
        if (!attempt.started) CallLoadingView.restart()
        setContentView(CallLoadingView(this))
    }

    override fun onResume() {
        super.onResume()
        if (isFinishing || attempt.asking) return
        val id = intent.data?.schemeSpecificPart ?: return finish()
        proceed(id, getSystemService(KeyguardManager::class.java).isKeyguardLocked)
    }

    private fun proceed(id: String, locked: Boolean) {
        val rings = P2PCallPlugin.rings(this)
        val isRinging = rings.current.value == id && rings.isRinging(SystemClock.elapsedRealtime())
        val host = VoiceHost.get(applicationContext)
        when (nextStep(attempt.started, MicAccess.of(this), attempt.asked, isRinging, host.ongoingId == id, locked,
            Build.VERSION.SDK_INT >= 26)) {
            Step.UNLOCK -> unlock { proceed(id, locked = false) }
            Step.ASK -> ask(id)
            Step.ANSWER -> answer(id)
            Step.OPEN -> {
                host.microphoneChanged()
                openApp()
                finish()
            }
            Step.LEAVE -> finish()
        }
    }

    /** Android's own unlock: its permission question does not show over the lock screen. Given up, the call goes on ringing. */
    @RequiresApi(26)
    private fun unlock(then: () -> Unit) {
        attempt.asking = true
        getSystemService(KeyguardManager::class.java).requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() {
                attempt.asking = false
                if (!isFinishing) then()
            }
            override fun onDismissCancelled() = finish()
            override fun onDismissError() = finish()
        })
    }

    private fun ask(id: String) {
        attempt.asking = true
        val withCamera = intent.action == RingAction.ANSWER_VIDEO && !isAllowed(Manifest.permission.CAMERA)
        VoiceHost.get(applicationContext).noteAsked(id, withCamera)
        MicAccess.noteAsked(this)
        question.launch(listOfNotNull(Manifest.permission.RECORD_AUDIO,
            Manifest.permission.CAMERA.takeIf { withCamera }).toTypedArray())
    }

    private fun answer(id: String) {
        waiting = lifecycleScope.launch {
            val open = attempt.awaitCall(id, { VoiceHost.get(applicationContext).owner?.callId }, ::dispatch)
            if (!isFinishing && open) openApp()
            finish()
        }
    }

    /** Never forward the one-use key or the incoming overlay flag to Capacitor. */
    private fun openApp() = startActivity(Intent(this, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION))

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

        /** Android's question, or its unlock before it, is on the screen. */
        var asking = false
        var asked = false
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
