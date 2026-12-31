package net.mqvi.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import androidx.core.content.ContextCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * What Android itself lets the call's service be without the microphone permission. Take it away before the run
 * (`adb shell pm revoke … RECORD_AUDIO`): an app cannot take it from itself and go on.
 */
@RunWith(AndroidJUnit4::class)
class VoiceCallServiceDeviceTest {
    private val phone = InstrumentationRegistry.getInstrumentation()
    private val context = phone.targetContext
    private val service = Intent(context, VoiceCallService::class.java)

    /** Of the running service, as the system has them; 0 when it is not in the foreground. */
    private fun types(): Int {
        val dump = ParcelFileDescriptor.AutoCloseInputStream(
            phone.uiAutomation.executeShellCommand("dumpsys activity services ${context.packageName}/net.mqvi.app.VoiceCallService"),
        ).bufferedReader().readText()
        val line = dump.lineSequence().firstOrNull { "isForeground=true" in it } ?: return 0
        return Regex("types=0x([0-9a-fA-F]+)").find(line)?.groupValues?.get(1)?.toInt(16) ?: error(line)
    }

    private fun typesWithin(ms: Long, expected: Int): Int {
        val end = SystemClock.elapsedRealtime() + ms
        while (types() != expected && SystemClock.elapsedRealtime() < end) SystemClock.sleep(100)
        return types()
    }

    @After
    fun stop() {
        context.stopService(service)
    }

    @Test
    fun runsAsAPhoneCallWithoutTheMicrophoneAndTakesItWhenItIsAllowed() {
        assumeTrue(ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
        ActivityScenario.launch(MainActivity::class.java).use {
            ContextCompat.startForegroundService(context, service)
            assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL, typesWithin(5_000, ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL))
            phone.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.RECORD_AUDIO)
            phone.runOnMainSync { VoiceCallService.refresh() }
            assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE, typesWithin(5_000, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE))
        }
    }
}
