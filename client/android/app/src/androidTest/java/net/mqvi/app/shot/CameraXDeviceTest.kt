package net.mqvi.app.shot

import android.Manifest
import android.net.Uri
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import net.mqvi.app.MainActivity
import net.mqvi.app.video.OneAtATime
import net.mqvi.app.video.PixelMove
import net.mqvi.app.video.VideoFacts
import net.mqvi.app.video.VideoJob
import net.mqvi.app.video.VideoRender
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import kotlin.concurrent.thread

/**
 * With the phone's own cameras: what CameraX and Media3 refuse, no stand-in in ShotCameraTest knows. The phone lies or stands
 * upright, with the app on its screen.
 */
@RunWith(AndroidJUnit4::class)
class CameraXDeviceTest {
    private companion object {
        val TALL = PageBox(0f, 0f, 540, 960)
        val WIDE = PageBox(0f, 0f, 960, 540)
    }

    private lateinit var app: ActivityScenario<MainActivity>
    private lateinit var device: CameraXDevice
    private lateinit var page: WebView
    private val made = mutableListOf<File>()

    private val events = object : CameraXDevice.Events {
        override fun onTilt(degrees: Int) = Unit
        override fun onRecording(elapsedMs: Long) = Unit
        override fun onBlocked(blocked: Boolean) = Unit
    }

    private fun onMain(work: suspend CoroutineScope.() -> Unit) = runBlocking { withTimeout(60_000) { withContext(Dispatchers.Main, work) } }

    @Before
    fun open() {
        val phone = InstrumentationRegistry.getInstrumentation()
        for (one in listOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)) {
            phone.uiAutomation.grantRuntimePermission(phone.targetContext.packageName, one)
        }
        app = ActivityScenario.launch(MainActivity::class.java)
        app.onActivity {
            page = WebView(it)
            it.addContentView(page, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
            device = CameraXDevice(it, page, events)
        }
    }

    @After
    fun close() {
        onMain { device.hide() }
        app.close()
        made.forEach { it.delete() }
    }

    private fun Shot.kept() = also { made += it.file }

    @Test
    fun turnsAndShootsWithEveryFlash() = onMain {
        device.show(TALL)
        for (flash in Flash.entries) for (front in listOf(false, true)) {
            device.flash = Flash.OFF
            val camera = device.open(front)
            device.flash = flash
            for (side in listOf(front, !front, front)) {
                if (camera.front != side) device.turn(camera, side)
                assertEquals("$flash from ${if (front) "front" else "back"}", side, device.lens(camera).front)
                assertTrue(device.take(camera).kept().file.length() > 0)
            }
            device.free(camera)
        }
    }

    @Test
    fun recordsOnWhileItIsTurnedWithTheFlashOn() = onMain {
        device.show(TALL)
        device.flash = Flash.ON
        val camera = device.open(true)
        val ended = CompletableDeferred<Pair<Shot?, Ending>>()
        val recording = device.record(camera, sound = true, maxBytes = 50_000_000) { shot, ending -> ended.complete(shot to ending) }
        for (side in listOf(false, true, false)) {
            delay(1_500)
            device.turn(camera, side)
        }
        delay(1_500)
        recording.stop()
        val (shot, ending) = ended.await()
        assertEquals(Ending.ASKED, ending)
        assertTrue("${shot?.durationMs} ms", checkNotNull(shot).kept().durationMs!! > 3_500)
        device.free(camera)
    }

    @Test
    fun cutsWhatIsShotToABoxThatChanged() = onMain {
        device.show(TALL)
        val camera = device.open(false)
        assertEquals(TALL.width.toDouble() / TALL.height, device.take(camera).kept().ratio(), 0.02)
        assertTrue(device.place(WIDE))
        device.turn(camera, false)
        assertEquals(WIDE.width.toDouble() / WIDE.height, device.take(camera).kept().ratio(), 0.02)
        device.free(camera)
    }

    private fun Shot.ratio() = width.toDouble() / height

    @Test
    fun givesTheCameraBackBehindTheScreenAndOpensItAgain() = onMain {
        device.show(TALL)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val shots = mutableListOf<Pair<Shot?, Ending>>()
        var ready = 0
        val camera = ShotCamera(scope, device, object : ShotCamera.Call {
            override suspend fun lend() = Unit
            override suspend fun takeBack() = Unit
        }, object : ShotCamera.Listener {
            override fun onReady(lens: Lens) { ready++ }
            override fun onFailed() = throw AssertionError("the camera did not open")
            override fun onRecorded(shot: Shot?, ending: Ending) { shots += shot?.kept() to ending }
        })
        camera.open(front = false)
        camera.startRecording(sound = true, maxBytes = 50_000_000)
        delay(2_000)
        camera.setVisible(false)
        withTimeout(10_000) { while (shots.isEmpty()) delay(50) }
        assertNotNull("the recording is kept", shots.single().first)
        camera.setVisible(true)
        withTimeout(10_000) { while (ready < 2) delay(50) }
        camera.take().kept()
        camera.close()
        scope.cancel()
    }

    @Test
    fun writesAVideoAndStopsWhenAskedFromAnotherThread() = onMain {
        device.show(TALL)
        val camera = device.open(false)
        val ended = CompletableDeferred<Shot?>()
        val recording = device.record(camera, sound = true, maxBytes = 50_000_000) { shot, _ -> ended.complete(shot) }
        delay(6_000)
        recording.stop()
        val shot = checkNotNull(ended.await()).kept()
        device.free(camera)

        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        fun job(name: String) = VideoJob(
            source = Uri.fromFile(shot.file), file = File(context.cacheDir, name).also { made += it }, startMs = 0, endMs = 5_000, sound = true,
            width = shot.width.toFloat(), height = shot.height.toFloat(), move = PixelMove(0.5f, 0f, 0f, 0.5f, 0f, 0f),
            outWidth = shot.width / 2, outHeight = shot.height / 2, videoBits = 2_000_000, audioBits = 96_000, layers = emptyList())

        val stopped = CompletableDeferred<Unit>()
        val begun = CompletableDeferred<Unit>()
        val work = OneAtATime(scope)
        val given = job("given-up.mp4")
        work.start(onStopped = { stopped.complete(Unit) }) { VideoRender(context).run(given) { begun.complete(Unit) } }
        withTimeout(20_000) { begun.await() }
        withContext(Dispatchers.IO) { thread(name = "CapacitorPlugins") { work.stop() }.join() }
        withTimeout(10_000) { stopped.await() }
        assertFalse(given.file.exists())

        val whole = job("whole.mp4")
        VideoRender(context).run(whole) {}
        val facts = withContext(Dispatchers.IO) { VideoFacts.of(context, Uri.fromFile(whole.file)) }
        assertEquals(listOf(whole.outWidth, whole.outHeight, true, true), listOf(facts.width, facts.height, facts.hasSound, facts.isPlain))
        assertTrue("${facts.durationMs} ms", facts.durationMs in 4_500..5_500)
        scope.cancel()
    }
}
