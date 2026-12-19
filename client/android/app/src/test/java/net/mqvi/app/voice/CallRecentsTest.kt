package net.mqvi.app.voice

import android.telecom.CallAttributes
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.UUID

class CallRecentsTest {
    @get:Rule val temp = TemporaryFolder()
    private val file get() = File(temp.root, "calls.json")
    private val id = UUID.randomUUID().toString()
    private val other = UUID.randomUUID().toString()
    private val video = CallRecents.Target("https://test.mqvi.net", "owner", "peer", true)

    @Test fun coldLaunchUsesTelecomIdAndOriginalMediaTypeOnce() {
        val first = CallRecents(file)
        first.remember(id, video)
        first.remember(other, video.copy(video = false))
        first.enqueue(id, 0)
        val next = CallRecents(file)
        assertNull(next.take("owner", video.server, 100))
        assertTrue(next.enqueue(id, 101))
        assertFalse(next.enqueue(id, 105))
        assertEquals(video, next.take("owner", video.server + "/", 110))
        assertFalse(next.enqueue(id, 112))
        assertNull(next.take("owner", video.server, 115))
        assertTrue(next.enqueue(other, 120))
        assertEquals(video.copy(video = false), next.take("owner", video.server, 121))
    }

    @Test fun explicitMediaChoiceAppliesOnlyToThisCallback() {
        for (original in listOf(video, video.copy(video = false))) {
            val book = CallRecents(file)
            book.remember(id, original)
            assertTrue(book.enqueue(id, 0, CallAttributes.AUDIO_CALL))
            assertEquals(video.copy(video = false), book.take("owner", video.server, 1))
            assertNull(book.take("owner", video.server, 2))
            assertTrue(book.enqueue(id, 3000, CallAttributes.VIDEO_CALL))
            assertEquals(video, book.take("owner", video.server, 3001))
            assertTrue(book.enqueue(id, 6000))
            assertEquals(original, book.take("owner", video.server, 6001))
        }
    }

    @Test fun aNewChoiceBeforeLoginDoesNotRestartTheDeadlineOrDialTwice() {
        val book = CallRecents(file)
        book.remember(id, video)
        assertTrue(book.enqueue(id, 0, CallAttributes.VIDEO_CALL))
        assertFalse(book.enqueue(id, 100, CallAttributes.AUDIO_CALL))
        assertFalse(book.enqueue(id, 200))
        assertEquals(video.copy(video = false), book.take("owner", video.server, 300))
        assertFalse(book.enqueue(id, 400, CallAttributes.VIDEO_CALL))
        assertNull(book.take("owner", video.server, 500))
        assertTrue(book.enqueue(id, 3000))
        assertFalse(book.enqueue(id, 32000, CallAttributes.AUDIO_CALL))
        assertNull(book.take("owner", video.server, 33001))
    }

    @Test fun unsupportedOrMalformedChoicesCannotStartAnOldVideoCall() {
        val book = CallRecents(file)
        book.remember(id, video)
        for (invalid in listOf(-1, 0, 3, Int.MAX_VALUE)) {
            assertTrue(book.enqueue(id, 0))
            assertFalse(book.enqueue(id, 1, invalid))
            assertNull(book.take("owner", video.server, 2))
        }
    }

    @Test fun requestedVideoCannotBypassOwnerOrHistoryValidation() {
        val book = CallRecents(file)
        book.remember(id, video.copy(video = false))
        book.enqueue(id, 0, CallAttributes.VIDEO_CALL)
        assertNull(book.take("other", video.server, 1))
        book.enqueue(id, 3000, CallAttributes.VIDEO_CALL)
        assertNull(book.take("owner", "https://mqvi.net", 3001))
        book.enqueue(other, 6000, CallAttributes.VIDEO_CALL)
        assertNull(book.take("owner", video.server, 6001))
    }

    @Test fun invalidOrMismatchedHistoryNeverDialsAfterAccountChange() {
        val book = CallRecents(file)
        book.remember(id, video)
        assertFalse(book.enqueue("sip:123", 0))
        assertFalse(book.enqueue("1-2-3-4-5", 0))
        assertTrue(book.enqueue(other, 0))
        assertNull(book.take("owner", video.server, 1))
        book.enqueue(id, 10)
        assertNull(book.take("else", video.server, 11))
        assertNull(book.take("owner", video.server, 12))
        book.enqueue(id, 3000)
        assertNull(book.take("owner", "https://mqvi.net", 3001))
        book.enqueue(id, 6000)
        assertNull(book.take("owner", video.server, 36001))
        book.enqueue(id, 40000)
        book.clear()
        assertFalse(file.exists())
        assertNull(book.take("owner", video.server, 40001))
    }

    @Test fun incompleteOrSelfCallsCannotCreateTargets() {
        assertNull(CallRecents.target(video.server, null, "peer", true))
        assertNull(CallRecents.target(video.server, "owner", "", false))
        assertNull(CallRecents.target(video.server, "owner", "owner", false))
        assertNull(CallRecents.target("http://host", "owner", "peer", true))
        assertEquals(video, CallRecents.target(video.server, "owner", "peer", true))
    }

    @Test fun oldAndCorruptRecordsFailClosed() {
        val book = CallRecents(file)
        book.remember(id, video)
        repeat(128) { book.remember(UUID.randomUUID().toString(), video) }
        book.enqueue(id, 1)
        assertNull(book.take("owner", video.server, 2))
        file.writeText("broken")
        book.enqueue(other, 10)
        assertNull(book.take("owner", video.server, 11))
        book.remember(id, video)
        book.enqueue(id, 15)
        assertEquals(video, book.take("owner", video.server, 16))
    }

    @Test fun samsungWithoutCallbacksUsesANonDialableAppAddressOnApi36() {
        val address = java.net.URI(CallRecents.address("SAMSUNG", 36, false))
        assertEquals("mqvi", address.scheme)
        assertEquals("Mqvi", address.schemeSpecificPart)
        assertTrue(CallRecents.address("samsung", 36, true).startsWith("sip:"))
        assertTrue(CallRecents.address("samsung", 35, false).startsWith("sip:"))
        assertTrue(CallRecents.address("other", 36, false).startsWith("sip:"))
    }

    @Test fun legacyDialersDoNotReceiveCallIdDigits() {
        val address = CallRecents.address("other", 26, false)
        assertTrue(address.matches(Regex("sip:[a-p]{32}@mqvi[.]invalid")))
        assertNotEquals(address, CallRecents.address("other", 26, false))
    }

    @Test fun timedOutAlertDoesNotKeepBlockingRedial() {
        val window = RingWindow("id", 35_000)
        assertTrue(window.isRinging(34_999))
        assertFalse(window.isRinging(35_000))
    }
}
