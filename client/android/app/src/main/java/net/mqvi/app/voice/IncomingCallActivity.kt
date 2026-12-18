package net.mqvi.app.voice

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.SystemClock
import android.view.View
import android.view.WindowManager
import android.widget.ImageButton
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import net.mqvi.app.P2PCallPlugin
import net.mqvi.app.R

/** The system notification owns the ringtone. Displaying this window never accepts a call. */
class IncomingCallActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val ring = RingAction.read(this, intent) ?: return finish()
        val owner = P2PCallPlugin.rings(this).current
        val deadline = intent.getLongExtra("deadline", 0L)
        fun live() = !isFinishing && owner.value == ring.id && SystemClock.elapsedRealtime() < deadline
        if (!live()) return finish()

        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        showCallWhenLocked()
        enableEdgeToEdge()
        setContentView(R.layout.incoming_call)
        ViewCompat.setOnApplyWindowInsetsListener(findViewById<View>(R.id.ring_screen)) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            insets
        }
        val video = intent.getBooleanExtra("video", false)
        findViewById<TextView>(R.id.incoming_caller).text = intent.getStringExtra("caller")
        findViewById<TextView>(R.id.incoming_call_type).setText(
            if (video) R.string.incoming_video_call else R.string.incoming_voice_call)
        findViewById<ImageButton>(R.id.incoming_decline).setOnClickListener {
            if (live()) sendBroadcast(ring.decline(this))
            finish()
        }
        val answer = findViewById<ImageButton>(R.id.incoming_answer)
        if (video) {
            answer.setImageResource(R.drawable.mqvi_ic_call_answer_video)
            answer.contentDescription = getString(R.string.answer_video_call)
        }
        answer.setOnClickListener {
            if (live() && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                startActivity(ring.answer(this, video))
            }
            finish()
        }
        lifecycleScope.launch {
            // Rotation or process restoration must not restart the ring window.
            withTimeoutOrNull(deadline - SystemClock.elapsedRealtime()) {
                owner.first { it != ring.id }
            }
            finish()
        }
    }
}
