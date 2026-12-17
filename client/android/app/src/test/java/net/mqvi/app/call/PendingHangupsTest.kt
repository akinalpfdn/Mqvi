package net.mqvi.app.call

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import net.mqvi.app.call.PendingHangups.Hangup
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyStoreException

@OptIn(ExperimentalCoroutinesApi::class)
class PendingHangupsTest {
    private val call = Hangup("a", "first", "https://one.invalid", System.currentTimeMillis())
    private class Disk(var data: List<Hangup> = emptyList()) : PendingHangups.Store {
        var locked = false
        var writeError = false
        var commitFailed = false
        var attempts = 0
        override fun read(): List<Hangup> {
            if (locked) throw KeyStoreException("locked")
            return data
        }
        override fun write(list: List<Hangup>): Boolean {
            attempts++
            if (writeError) throw KeyStoreException("cannot encrypt")
            if (commitFailed) return false
            data = list
            return true
        }
    }

    @Test fun savesOffCallerBeforeNetworkAndReplaysAfterRestart() = runTest {
        val disk = Disk()
        val dispatcher = StandardTestDispatcher(testScheduler)
        var requests = 0
        val queue = PendingHangups(backgroundScope, disk, dispatcher, {
            assertEquals(listOf(call), disk.data)
            requests++
            0
        }, {})
        val save = queue.report(call)
        assertFalse(save.isCompleted)
        assertEquals(0, disk.attempts)
        runCurrent()
        assertTrue(save.isCompleted)
        queue.deliverPending()
        advanceTimeBy(7_001)
        assertEquals(3, requests)
        assertEquals(listOf(call), disk.data)
        PendingHangups(backgroundScope, disk, dispatcher, { 204 }, {}).deliverPending()
        runCurrent()
        assertTrue(disk.data.isEmpty())
    }

    @Test fun unavailableKeyDoesNotOverwriteOlderCallsOrBlockNetwork() = runTest {
        val other = call.copy(serverUrl = "https://two.invalid")
        val disk = Disk(listOf(other)).apply { locked = true }
        var online = false
        val sent = mutableListOf<Hangup>()
        val queue = PendingHangups(backgroundScope, disk, StandardTestDispatcher(testScheduler), {
            sent += it
            if (online) 204 else 503
        }, {})
        queue.report(call)
        runCurrent()
        assertEquals(listOf(call), sent)
        assertEquals(0, disk.attempts)
        disk.locked = false
        advanceTimeBy(2_001)
        assertEquals(setOf(call, other), disk.data.toSet())
        online = true
        queue.deliverPending()
        advanceTimeBy(5_001)
        assertTrue(other in sent)
        assertTrue(disk.data.isEmpty())
    }

    @Test fun failedEncryptionAndFalseCommitKeepMemoryRetryable() = runTest {
        val disk = Disk().apply { writeError = true }
        val logs = mutableListOf<String>()
        var requests = 0
        val queue = PendingHangups(backgroundScope, disk, StandardTestDispatcher(testScheduler), {
            requests++
            0
        }, { logs.add(it) })
        queue.report(call)
        runCurrent()
        assertEquals(1, requests)
        disk.writeError = false
        disk.commitFailed = true
        advanceTimeBy(2_001)
        assertTrue(disk.data.isEmpty())
        disk.commitFailed = false
        advanceTimeBy(5_001)
        assertEquals(listOf(call), disk.data)
        assertTrue(logs.any { "commit failed" in it })
        assertFalse(logs.any { call.key in it || call.serverUrl in it || "cannot encrypt" in it })
    }

    @Test fun staleSuccessDoesNotDeleteNewerKeyAndExpiredCallsAreNotSent() = runTest {
        val disk = Disk(listOf(call.copy(callId = "expired", since = 0)))
        val newer = call.copy(key = "second")
        val sent = mutableListOf<Hangup>()
        lateinit var queue: PendingHangups
        queue = PendingHangups(backgroundScope, disk, StandardTestDispatcher(testScheduler), {
            sent += it
            if (it == call) {
                queue.report(newer)
                204
            } else 503
        }, {})
        queue.deliverPending()
        queue.report(call)
        runCurrent()
        assertEquals(listOf(call, newer), sent)
        assertEquals(listOf(newer), disk.data)
    }
}
