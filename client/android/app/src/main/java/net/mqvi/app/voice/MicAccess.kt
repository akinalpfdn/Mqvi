package net.mqvi.app.voice

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.util.Log
import java.io.File
import java.io.IOException

/** Whether Android lets the app have the microphone, and whether it would still ask the user. */
internal object MicAccess {
    enum class Status { GRANTED, PROMPT, DENIED }

    /** Of this installation alone: a backup would bring it back to one that Android lets ask anew. */
    private fun asked(context: Context) = File(context.noBackupFilesDir, "mic-asked")

    fun isGranted(context: Context) = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    /** Android tells "never asked" and "never again" apart only by whether it was asked at all. */
    fun noteAsked(context: Context) {
        try {
            asked(context).createNewFile()
        } catch (e: IOException) {
            // The question is still shown. Refused for good, the next one closes by itself.
            Log.w("MqviVoice", "Microphone question not noted: ${e.javaClass.simpleName}")
        }
    }

    fun of(activity: Activity): Status {
        val asked = asked(activity)
        val status = statusOf(isGranted(activity),
            activity.shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO), asked.exists())
        // Android takes the permission back from an app that is not used for long, and asks anew then.
        if (status == Status.GRANTED) asked.delete()
        return status
    }

    /** [refusedOnce]: Android's word for "refused, but may be asked again". */
    fun statusOf(granted: Boolean, refusedOnce: Boolean, asked: Boolean) = when {
        granted -> Status.GRANTED
        refusedOnce || !asked -> Status.PROMPT
        else -> Status.DENIED
    }
}
