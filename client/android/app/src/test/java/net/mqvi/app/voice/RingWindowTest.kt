package net.mqvi.app.voice

import org.junit.Assert.*
import org.junit.Test

class RingWindowTest {
    @Test fun delayedCancelAndDuplicateCannotReplaceTheNewRing() {
        val rings = RingWindow()
        val events = mutableListOf<String>()
        rings.post("a") { events += "a" }
        rings.post("a") { fail("duplicate ring") }
        rings.post("b") { events += "b" }
        rings.close("a") { fail("cancelled the new notification") }
        rings.post("a") { fail("stale invitation") }
        assertEquals("b", rings.current.value)
        rings.close("b") { events += "cancel" }
        rings.close("b") { fail("duplicate cancel") }
        assertNull(rings.current.value)
        assertEquals(listOf("a", "b", "cancel"), events)
    }

    @Test fun otherDeviceCanAnswerBeforeThePushArrives() {
        val rings = RingWindow()
        rings.close("a") { fail("nothing posted") }
        rings.post("a") { fail("already answered") }
        rings.post("") { fail("empty id") }
        assertNull(rings.current.value)
    }

    @Test fun restoredNotificationRetainsItsOwnerUntilMatchingCancel() {
        val rings = RingWindow("cold")
        rings.close("other") { fail("wrong call") }
        assertEquals("cold", rings.current.value)
        rings.close("cold") {}
        assertNull(rings.current.value)
    }

    @Test fun failedPostDoesNotOrphanPreviousNotification() {
        val rings = RingWindow("restored")
        assertThrows(SecurityException::class.java) {
            rings.post("new") { throw SecurityException() }
        }
        assertEquals("restored", rings.current.value)
        rings.post("new") {}
        assertEquals("new", rings.current.value)
    }

    @Test fun delayedPushGetsOnlyTheRemainingWindow() {
        assertEquals(0L, RingWindow.remaining(1000, 51000))
        assertEquals(0L, RingWindow.remaining(1000, 71000))
        assertEquals(1000L, RingWindow.remaining(1000, 50000))
        assertEquals(RingWindow.TIMEOUT, RingWindow.remaining(0, 52000))
        assertEquals(RingWindow.TIMEOUT, RingWindow.remaining(2000, 1000))
    }
}
