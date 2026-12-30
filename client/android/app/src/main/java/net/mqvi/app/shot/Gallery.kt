package net.mqvi.app.shot

import android.app.Activity
import android.net.Uri
import android.os.Build
import android.os.ext.SdkExtensions
import android.view.View

/**
 * The phone's gallery inside of ours. The plugin knows no more than this: Capacitor looks through its methods on every
 * phone, and on most of them GalleryPanel's own types do not exist.
 */
internal interface Gallery {
    val view: View

    /** Low it shows the newest and hands pulls on; large it scrolls. */
    fun setLarge(large: Boolean)
    fun setShown(shown: Boolean)
    fun unmark(uri: Uri)
    fun close()

    interface Events {
        fun onMarked(uris: List<Uri>)
        fun onUnmarked(uris: List<Uri>)

        /** The user pulled the low panel up. */
        fun onPulled()
        fun onDone()

        /** It is over; a new panel is needed. */
        fun onGone(cause: Throwable)
    }

    companion object {
        /** Null on a phone without such a panel: it came with Android 14, and to those phones with an update. */
        fun create(activity: Activity, most: Int, photosOnly: Boolean, events: Events): Gallery? =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
                SdkExtensions.getExtensionVersion(Build.VERSION_CODES.UPSIDE_DOWN_CAKE) >= 15
            ) GalleryPanel(activity, most, photosOnly, events) else null
    }
}
