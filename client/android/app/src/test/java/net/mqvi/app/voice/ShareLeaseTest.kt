package net.mqvi.app.voice

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareLeaseTest {
    private val lease = ShareLease<Any>()
    private val room = Any()

    @Test fun shouldEndTheShareWhenItsCallLeavesTheRoom() {
        val start = lease.begin(room)
        assertTrue(lease.holds(start))
        assertTrue(lease.lost(room))
        assertFalse(lease.holds(start))
    }

    @Test fun shouldKeepTheShareWhenAnotherRoomIsLeft() {
        val start = lease.begin(room)
        assertFalse(lease.lost(Any()))
        assertTrue(lease.holds(start))
    }

    @Test fun shouldKeepAChannelShareWhenTheVoiceRoomIsLeft() {
        val start = lease.begin(null)
        assertFalse(lease.lost(room))
        assertTrue(lease.holds(start))
    }

    @Test fun shouldNotLetAnOlderStartGoOnAfterAStopOrANewerStart() {
        val stopped = lease.begin(room)
        lease.end()
        assertFalse(lease.holds(stopped))
        assertFalse("already over", lease.lost(room))

        val older = lease.begin(room)
        val newer = lease.begin(room)
        assertFalse(lease.holds(older))
        assertTrue(lease.holds(newer))
    }
}
