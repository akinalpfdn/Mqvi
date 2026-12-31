package net.mqvi.app.voice

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager

/** Whether Android lets the app have the microphone, and whether it would still ask the user. */
internal object MicAccess {
    enum class Status { GRANTED, PROMPT, DENIED }

    private const val PREFS = "call_audio"
    private const val ASKED = "mic_asked"

    fun isGranted(context: Context) = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    /** Android tells "never asked" and "never again" apart only by whether it was asked at all. */
    fun noteAsked(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(ASKED, true).apply()

    fun of(activity: Activity): Status {
        val asked = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val status = statusOf(isGranted(activity),
            activity.shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO), asked.getBoolean(ASKED, false))
        // Android takes the permission back from an app that is not used for long, and asks anew then.
        if (status == Status.GRANTED && asked.contains(ASKED)) asked.edit().remove(ASKED).apply()
        return status
    }

    /** [refusedOnce]: Android's word for "refused, but may be asked again". */
    fun statusOf(granted: Boolean, refusedOnce: Boolean, asked: Boolean) = when {
        granted -> Status.GRANTED
        refusedOnce || !asked -> Status.PROMPT
        else -> Status.DENIED
    }
}
