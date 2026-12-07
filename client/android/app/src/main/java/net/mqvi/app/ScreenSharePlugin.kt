package net.mqvi.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionManager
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
import io.livekit.android.audio.NoAudioHandler
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room
import io.livekit.android.room.track.screencapture.ScreenCaptureParams
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.cancel

/**
 * Capacitor plugin for Android screen sharing via MediaProjection + LiveKit.
 *
 * Android WebView doesn't support getDisplayMedia(), so we use native
 * MediaProjection API and publish the screen capture track through a
 * separate LiveKit room connection (same pattern as iOS ReplayKit).
 *
 * JS calls start({ url, token }) -> native permission dialog -> LiveKit publish.
 * JS calls stop() -> disconnect room -> release MediaProjection.
 * The system ending the capture (the user's "stop" in the notification or status bar, or the
 * projection being revoked) -> cleanup -> "screenShareStopped" event, as on iOS.
 * The server ending the room (the share's identity removed) -> the same: the SDK then stops the
 * capture itself without calling onStop, so the room's Disconnected event is how we hear of it.
 */
@CapacitorPlugin(name = "ScreenShare")
class ScreenSharePlugin : Plugin() {

    private var room: Room? = null
    /** The room once its share is live; a room that fails while connecting is not reported as stopped. */
    private var liveRoom: Room? = null
    private var roomEvents: Job? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var pendingUrl: String? = null
    private var pendingToken: String? = null
    /** Set while stop() tears the share down, so the projection ending then is not reported as the user's. */
    @Volatile private var stoppingByRequest = false
    /** Bumped by stop(), on the main thread: a start still connecting sees it and gives up. */
    private var startGeneration = 0

    /** stop() came while this share was starting. */
    private class StartCancelled : Exception("screen share was stopped before it started")

    @PluginMethod
    fun start(call: PluginCall) {
        val url = call.getString("url")
        val token = call.getString("token")

        if (url.isNullOrEmpty() || token.isNullOrEmpty()) {
            call.reject("url and token are required")
            return
        }

        pendingUrl = url
        pendingToken = token

        val projectionManager = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE)
            as MediaProjectionManager
        val intent = projectionManager.createScreenCaptureIntent()

        startActivityForResult(call, intent, "handleScreenCaptureResult")
    }

    @ActivityCallback
    private fun handleScreenCaptureResult(call: PluginCall, result: ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK || result.data == null) {
            // Coded, so the app can tell the user saying no from a share that failed to start —
            // the first is not worth reporting (client/src/utils/shareStartFailure.ts).
            call.reject("Screen capture permission denied", "PERMISSION_DENIED")
            pendingUrl = null
            pendingToken = null
            return
        }

        val mediaProjectionData = result.data!!
        val url = pendingUrl
        val token = pendingToken
        pendingUrl = null
        pendingToken = null
        if (url == null || token == null) {
            // stop() came while the system prompt was up: there is no share to start any more.
            call.reject("Screen share was stopped before it started", "CANCELLED")
            return
        }
        val generation = startGeneration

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

                startedRoom.connect(url, token)
                if (generation != startGeneration) throw StartCancelled()

                // LiveKit Android SDK handles MediaProjection internally via ScreenCaptureParams.
                // onStop is how the app learns the capture ended without it: nothing else tells JS,
                // and the share would stay "live" with nothing on the wire.
                val params = ScreenCaptureParams(mediaProjectionData, onStop = { handleProjectionStopped() })
                startedRoom.localParticipant.setScreenShareEnabled(true, params)
                if (generation != startGeneration) throw StartCancelled()
                liveRoom = startedRoom

                val ret = JSObject()
                ret.put("started", true)
                call.resolve(ret)
            } catch (e: Exception) {
                // Only this start's room: after a stop and a newer start, `room` is someone else's.
                if (newRoom != null && room === newRoom) cleanup()
                if (generation != startGeneration) {
                    call.reject("Screen share was stopped before it started", "CANCELLED")
                } else {
                    call.reject("Failed to start screen share: ${e.message}")
                }
            }
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        scope.launch {
            startGeneration++
            pendingUrl = null
            pendingToken = null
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
        val ret = JSObject()
        ret.put("active", room != null)
        call.resolve(ret)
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
        scope.launch { cleanup() }
        scope.cancel()
        super.handleOnDestroy()
    }
}
