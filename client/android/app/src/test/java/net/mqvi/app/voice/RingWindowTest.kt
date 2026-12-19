package net.mqvi.app.voice

import org.junit.Assert.*
import org.junit.Test

class RingWindowTest {
    @Test fun bindingRefreshKeepsTheRingButRevocationStopsItAndBlocksLatePushes() {
        val rings = RingWindow("cold")
        var cancellations = 0
        assertFalse(rings.rebind({ false }) { fail() })
        assertEquals("cold", rings.current.value)
        assertTrue(rings.rebind({ true }) { cancellations++ })
        assertNull(rings.current.value)
        assertFalse(rings.take("cold", 1) { fail() })
        rings.post("cold") { fail("replayed after logout") }
        rings.post("new") {}
        rings.post("late", valid = { false }) { fail("previous registration") }
        assertEquals("new", rings.current.value)
        assertEquals(1, cancellations)
    }

    @Test fun takingOverTheRingtoneDoesNotConsumeTheHardwareAnswer() {
        val rings = RingWindow()
        rings.silence("a") { fail() }
        rings.post("a", silent = true) {}
        rings.silence("a") { fail("already silent") }
        assertThrows(IllegalStateException::class.java) {
            rings.take("a", 1) { error("start denied") }
        }
        assertTrue(rings.take("a", 2) {})
        assertFalse(rings.take("a", 3) { fail() })
        rings.post("a") { fail("replay") }
        assertNull(rings.current.value)
    }

    @Test fun overlaySilencesOnlyItsOwnRingAndCancellationInvalidatesTheGrant() {
        val rings = RingWindow("a")
        var silenced = 0
        rings.silence("b") { fail() }
        repeat(2) { rings.silence("a") { silenced++ } }
        assertEquals(1, silenced)
        assertEquals("a", rings.current.value)
        rings.close("a") {}
        assertFalse(rings.take("a", 1) { fail() })
    }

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

    @Test fun expiredActionsCloseTheAlertButCannotAnswerEvenAfterProcessRestoration() {
        val rings = RingWindow("cold", 100)
        var cancelled = 0
        assertFalse(rings.take("cold", 100) { cancelled++ })
        rings.post("new", deadline = 200) {}
        assertFalse(rings.take("new", 201) { cancelled++ })
        assertEquals(2, cancelled)
        assertNull(rings.current.value)
        rings.post("live", deadline = 300) {}
        assertTrue(rings.take("live", 299) {})
    }

    @Test fun deadlineIsRelativeToElapsedTimeAndLateDeclineIsStillSingleUse() {
        val rings = RingWindow()
        val deadline = RingWindow.deadline(1000)
        assertEquals(36000L, deadline)
        rings.post("live", deadline = deadline) {}
        assertTrue(rings.take("live", 35999) {})
        rings.post("late", deadline = deadline) {}
        assertFalse(rings.decline("live") { fail() })
        assertTrue(rings.decline("late") {})
        assertFalse(rings.decline("late") { fail() })
        assertFalse(rings.take("late", 36001) { fail() })
    }

    @Test fun foregroundNeverUsesCallStyleAndRejectedBackgroundAlertFallsBackOnce() {
        val attempts = mutableListOf<Boolean>()
        assertTrue(RingWindow.alert(true, true) { attempts += it })
        assertEquals(listOf(false), attempts)
        attempts.clear()
        assertTrue(RingWindow.alert(true, false) {
            attempts += it
            if (it) throw IllegalArgumentException("CallStyle denied")
        })
        assertEquals(listOf(true, false), attempts)
        assertFalse(RingWindow.alert(true, false) { throw SecurityException() })
        assertTrue(RingWindow.alert(false, false) { assertFalse(it) })
    }
}
