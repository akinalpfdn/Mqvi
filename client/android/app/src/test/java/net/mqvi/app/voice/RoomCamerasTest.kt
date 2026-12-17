package net.mqvi.app.voice

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

class RoomCamerasTest {
    @Test
    fun remoteMicBadgeFollowsPublicationFromSilentJoinToUnpublish() {
        assertEquals(listOf(true, false, true, false, true),
            listOf(null, false, true, false, null).map { RoomCameras.remoteMicMuted(it) })
    }

    private val room = RoomCameras.State(7, "me", true, true, listOf("peer"), emptyList(), false)

    @Test
    fun videoAnswerPublishesToTheConnectedRoom() = runTest {
        val published = mutableListOf<Int>()
        RoomCameras.startForAnswer(room, true) { published.add(it) }
        assertEquals(listOf(room.generation), published)
    }

    @Test
    fun skipsMissingPermissionsEndedRoomsAndDuplicateCapture() = runTest {
        val unexpected: suspend (Int) -> Unit = { throw AssertionError("Unexpected camera start") }
        RoomCameras.startForAnswer(room, false, unexpected)
        RoomCameras.startForAnswer(null, true, unexpected)
        RoomCameras.startForAnswer(room.copy(allowed = false), true, unexpected)
        RoomCameras.startForAnswer(room.copy(cameras = listOf("me")), true, unexpected)
    }

    @Test
    fun cameraFailureDoesNotAbortAnswerOrRetry() = runTest {
        var attempts = 0
        RoomCameras.startForAnswer(room, true) {
            attempts++
            error("Camera in use")
        }
        assertEquals(1, attempts)
    }
}
