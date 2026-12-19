package net.mqvi.app.voice

import android.content.Context
import android.os.Build
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.io.File

/** Process-wide, like VoiceHost. A WebView or Activity can be replaced during a call. */
internal object TelecomRedial {
    // API 36.1 constants, while the app compiles against 36.0.
    const val ACTION = "android.telecom.action.CALL_BACK"
    const val EXTRA_UUID = "android.telecom.extra.UUID"
    // TelecomManager.EXTRA_CALL_TYPE (API 37). Older dialers omit it.
    const val EXTRA_CALL_TYPE = "android.telecom.extra.CALL_TYPE"
    val supported get() = Build.VERSION.SDK_INT >= 36 && Build.VERSION.SDK_INT_FULL > Build.VERSION_CODES_FULL.BAKLAVA

    private val io = CoroutineScope(SupervisorJob() + Dispatchers.IO.limitedParallelism(1))
    private var history: CallRecents? = null

    fun run(context: Context, failed: () -> Unit = {}, action: CallRecents.() -> Unit) {
        val app = context.applicationContext
        io.launch {
            try {
                val book = history ?: CallRecents(File(app.noBackupFilesDir, "telecom-recalls.json")).also { history = it }
                book.action()
            } catch (e: Exception) {
                // Call history is optional and must not interrupt an answer or microphone setup.
                Log.w("MqviTelecom", "Callback history unavailable: ${e.javaClass.simpleName}")
                failed()
            }
        }
    }
}
