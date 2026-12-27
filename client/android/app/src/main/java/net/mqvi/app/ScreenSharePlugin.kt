package net.mqvi.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.hardware.display.DisplayManager
import android.media.projection.MediaProjectionManager
import android.util.DisplayMetrics
import android.view.Display
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import io.livekit.android.AudioOptions
import io.livekit.android.LiveKit
import io.livekit.android.LiveKitOverrides
import io.livekit.android.RoomOptions
import io.livekit.android.audio.NoAudioHandler
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room
import io.livekit.android.room.participant.VideoTrackPublishDefaults
import io.livekit.android.room.track.LocalVideoTrackOptions
import io.livekit.android.room.track.VideoCaptureParameter
import io.livekit.android.room.track.VideoEncoding
import io.livekit.android.room.track.screencapture.ScreenCaptureParams
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.cancel
import net.mqvi.app.voice.ShareLease
import net.mqvi.app.voice.ShareSize
import net.mqvi.app.voice.VoiceHost

private const val SHARE_FPS = 30

/**
 * Capacitor plugin for Android screen sharing via MediaProjection + LiveKit.
 *
 * Android WebView doesn't support getDisplayMedia(), so we use native
 * MediaProjection API and publish the screen capture track through a
 * separate LiveKit room connection (same pattern as iOS ReplayKit).
 *
 * JS calls start({ url, token, shortSide, maxBitrate }) -> native permission dialog -> LiveKit publish.
 * JS calls stop() -> disconnect room -> release MediaProjection.
 * The system ending the capture (the user's "stop" in the notification or status bar, or the
 * projection being revoked) -> cleanup -> "screenShareStopped" event, as on iOS.
 * The server ending the room (the share's identity removed) -> the same: the SDK then stops the
 * capture itself without calling onStop, so the room's Disconnected event is how we hear of it.
 * A share in a DM or group call ({ callId }) also ends with the call's own connection: the page may be
 * asleep behind the app being shared when the call ends.
 */
@CapacitorPlugin(name = "ScreenShare")
class ScreenSharePlugin : Plugin() {

    private var room: Room? = null
    /** The room once its share is live; a room that fails while connecting is not reported as stopped. */
    private var liveRoom: Room? = null
    private var roomEvents: Job? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var host: VoiceHost
    private val lease = ShareLease<Room>()
    private val onCallRoomLeft: (Room) -> Unit = ::handleCallRoomLeft
    /** The call the current share belongs to, null in a channel. */
    private var shareCallId: String? = null

    /** A start waiting on the system prompt. */
    private class Pending(val url: String, val token: String, val shortSide: Int, val maxBitrate: Int, val start: Int)
    private var pending: Pending? = null
    /** Set while stop() tears the share down, so the projection ending then is not reported as the user's. */
    @Volatile private var stoppingByRequest = false

    /** stop() came while this share was starting. */
    private class StartCancelled : Exception("screen share was stopped before it started")

    override fun load() {
        host = VoiceHost.get(context)
        host.engine.onRoomLeft = onCallRoomLeft
    }

    @PluginMethod
    fun start(call: PluginCall) {
        val url = call.getString("url")
        val token = call.getString("token")

        if (url.isNullOrEmpty() || token.isNullOrEmpty()) {
            call.reject("url and token are required")
            return
        }

        val callId = call.getString("callId")
        val shortSide = call.getInt("shortSide")
        val maxBitrate = call.getInt("maxBitrate")
        if (shortSide == null || maxBitrate == null) {
            call.reject("shortSide and maxBitrate are required")
            return
        }
        scope.launch {
            val callRoom = callId?.let { host.callRoom(it) }
            if (callId != null && callRoom == null) {
                // The page asks again (client/src/utils/phoneShare.ts).
                call.reject("The call is not connected", "CALL_NOT_READY")
                return@launch
            }
            pending = Pending(url, token, shortSide, maxBitrate, lease.begin(callRoom))
            shareCallId = callId

            val projectionManager = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE)
                as MediaProjectionManager
            startActivityForResult(call, projectionManager.createScreenCaptureIntent(), "handleScreenCaptureResult")
        }
    }

    @ActivityCallback
    private fun handleScreenCaptureResult(call: PluginCall, result: ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK || result.data == null) {
            // Coded, so the app can tell the user saying no from a share that failed to start —
            // the first is not worth reporting (client/src/utils/shareStartFailure.ts).
            call.reject("Screen capture permission denied", "PERMISSION_DENIED")
            pending = null
            return
        }

        val mediaProjectionData = result.data!!
        val wanted = pending
        pending = null
        if (wanted == null || !lease.holds(wanted.start)) {
            // stop() came, or the call ended, while the system prompt was up: nothing to start any more.
            call.reject("Screen share was stopped before it started", "CANCELLED")
            return
        }

        scope.launch {
            var newRoom: Room? = null
            try {
                // A previous share's room that was never stopped must not be overwritten while live.
                cleanup()
                // Video only, and voice runs in its own native room (NativeVoicePlugin): this room must
                // not take over the audio. LiveKit's default handler sets the communication mode and
                // audio focus when a room connects and restores what it found when it disconnects —
                // done by a second room, that rewrites the call's audio under it.
                val startedRoom = LiveKit.create(
                    context,
                    options = shareOptions(wanted),
                    overrides = LiveKitOverrides(
                        audioOptions = AudioOptions(
                            audioHandler = NoAudioHandler(),
                            disableCommunicationModeWorkaround = true,
                        ),
                    ),
                )
                newRoom = startedRoom
                room = startedRoom
                roomEvents = scope.launch {
                    startedRoom.events.collect { event ->
                        if (event is RoomEvent.Disconnected) handleRoomClosed(startedRoom)
                    }
                }

                startedRoom.connect(wanted.url, wanted.token)
                if (!lease.holds(wanted.start)) throw StartCancelled()

                // LiveKit Android SDK handles MediaProjection internally via ScreenCaptureParams.
                // onStop is how the app learns the capture ended without it: nothing else tells JS,
                // and the share would stay "live" with nothing on the wire.
                val params = ScreenCaptureParams(mediaProjectionData, onStop = { handleProjectionStopped() })
                startedRoom.localParticipant.setScreenShareEnabled(true, params)
                if (!lease.holds(wanted.start)) throw StartCancelled()
                liveRoom = startedRoom

                val ret = JSObject()
                ret.put("started", true)
                call.resolve(ret)
            } catch (e: Exception) {
                // Only this start's room: after a stop and a newer start, `room` is someone else's.
                if (newRoom != null && room === newRoom) cleanup()
                if (!lease.holds(wanted.start)) {
                    call.reject("Screen share was stopped before it started", "CANCELLED")
                } else {
                    call.reject("Failed to start screen share: ${e.message}")
                }
            }
        }
    }

    /** The size and rate the user picked. The SDK would send the whole screen at whatever rate it settles on. */
    private fun shareOptions(wanted: Pending): RoomOptions {
        val screen = DisplayMetrics()
        val displays = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
        @Suppress("DEPRECATION") // the whole screen, which is what is captured, on every supported version
        displays.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(screen)
        val size = ShareSize.of(screen.widthPixels, screen.heightPixels, wanted.shortSide)
        return RoomOptions(
            screenShareTrackCaptureDefaults = LocalVideoTrackOptions(
                isScreencast = true,
                // Long side first: the SDK turns it with the screen.
                captureParams = VideoCaptureParameter(size.long, size.short, SHARE_FPS, adaptOutputToDimensions = false),
            ),
            screenShareTrackPublishDefaults = VideoTrackPublishDefaults(
                videoEncoding = VideoEncoding(wanted.maxBitrate, SHARE_FPS),
                simulcast = false,
            ),
        )
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        scope.launch {
            lease.end()
            pending = null
            stoppingByRequest = true
            try {
                cleanup()
            } finally {
                stoppingByRequest = false
            }
            val ret = JSObject()
            ret.put("stopped", true)
            call.resolve(ret)
        }
    }

    @PluginMethod
    fun isActive(call: PluginCall) {
        scope.launch {
            val ret = JSObject()
            ret.put("active", liveRoom != null)
            ret.put("callId", shareCallId)
            call.resolve(ret)
        }
    }

    /** The call ended, dropped or moved to another room: its share, live or still starting, is over. */
    private fun handleCallRoomLeft(left: Room) {
        if (!lease.lost(left)) return
        pending = null
        val wasLive = liveRoom != null
        scope.launch {
            cleanup()
            if (wasLive) notifyListeners("screenShareStopped", JSObject())
        }
    }

    /** The capture ended without stop(): tear the room down and tell JS, as iOS does. */
    private fun handleProjectionStopped() {
        if (stoppingByRequest || room == null) return
        scope.launch {
            cleanup()
            notifyListeners("screenShareStopped", JSObject())
        }
    }

    /** The server ended the share's room: tear down what is left and tell JS, as for the projection. */
    private fun handleRoomClosed(closed: Room) {
        if (stoppingByRequest || liveRoom !== closed) return
        scope.launch {
            cleanup()
            notifyListeners("screenShareStopped", JSObject())
        }
    }

    // References are dropped before disconnecting, so the Disconnected that our own disconnect
    // raises is not taken for the server ending the room.
    private suspend fun cleanup() {
        val closing = room
        room = null
        liveRoom = null
        roomEvents?.cancel()
        roomEvents = null
        if (closing == null) return
        try {
            closing.localParticipant.setScreenShareEnabled(false)
            closing.disconnect()
            closing.release()
        } catch (_: Exception) {}
    }

    override fun handleOnDestroy() {
        if (host.engine.onRoomLeft === onCallRoomLeft) host.engine.onRoomLeft = null
        lease.end()
        // In the process's scope: a call outlives this activity, and cancelling our own scope would
        // drop the cleanup before it ran and leave the capture on.
        host.scope.launch { cleanup() }
        scope.cancel()
        super.handleOnDestroy()
    }
}
