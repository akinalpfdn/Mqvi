package net.mqvi.app.call

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class CallKeepAliveTest {

    @Test
    fun onlyTheCurrentGroupRoomTriggersRecovery() = runTest {
        val changes = mutableListOf<Int>()
        val ticker = CallKeepAlive(backgroundScope, StandardTestDispatcher(testScheduler),
            refused = { _, status -> changes += status }) { request, _ -> if (request.room == null) 204 else 409 }
        ticker.start(target, 5000)
        runCurrent()
        assertTrue(changes.isEmpty())
        ticker.start(target.copy(room = "dmcall_a"), 5000)
        runCurrent()
        assertEquals(listOf(409), changes)
        ticker.stop()
        advanceTimeBy(6000)
        assertEquals(1, changes.size)
    }

    @Test
    fun `should report a call that moved away once and not retry it`() = runTest {
        val refusals = mutableListOf<Pair<CallKeepAlive.Target, Int>>()
        var sent = 0
        lateinit var ticker: CallKeepAlive
        ticker = CallKeepAlive(backgroundScope, StandardTestDispatcher(testScheduler),
            refused = { at, status -> refusals += at to status; ticker.stop() }) { _, _ -> sent++; 403 }
        ticker.start(target, 5000)
        advanceTimeBy(20_000)
        assertEquals(listOf(target to 403), refusals)
        assertEquals(1, sent)
    }

    @Test
    fun `should say nothing about a refusal that arrives after new keys`() = runTest {
        val refusals = mutableListOf<Int>()
        val sent = mutableListOf<String>()
        lateinit var ticker: CallKeepAlive
        ticker = CallKeepAlive(backgroundScope, StandardTestDispatcher(testScheduler),
            refused = { _, status -> refusals += status }) { request, _ ->
            sent += request.key
            if (request.key != "key") return@CallKeepAlive 204
            // The call moves back here while the old key's answer is on its way.
            ticker.start(target.copy(key = "new"), 5000)
            403
        }
        ticker.start(target, 5000)
        advanceTimeBy(20_000)
        assertEquals("key", sent.first())
        assertTrue("new" in sent)
        assertTrue(refusals.isEmpty())
    }

    @Test
    fun `should keep trying a call the server answers 409 or 500 about`() = runTest {
        for (status in listOf(409, 500)) {
            var sent = 0
            val ticker = CallKeepAlive(backgroundScope, StandardTestDispatcher(testScheduler),
                refused = { _, _ -> throw AssertionError("let go on $status") }, warn = {}) { _, _ -> sent++; status }
            ticker.start(target, 5000)
            advanceTimeBy(5_500)
            assertTrue(sent >= 3)
            ticker.stop()
        }
    }

    private val target = CallKeepAlive.Target("c1", "key", "https://example.invalid")

    @Test
    fun `should send one keep-alive per interval while it runs`() = runTest {
        val sent = mutableListOf<Long>()
        val keepAlive = CallKeepAlive(backgroundScope, StandardTestDispatcher(testScheduler)) { _, _ ->
            sent += testScheduler.currentTime
            204
        }

        keepAlive.start(target, 5_000)
        runCurrent()
        advanceTimeBy(15_001)

        assertEquals(listOf(0L, 5_000L, 10_000L, 15_000L), sent)
    }

    // Review 2026-12-09: with a 10 s interval counted from the end of each request, one failed
    // request pushed the next one past the server's 20 s window and the call was hung up.
    @Test
    fun `should retry a failed keep-alive at once instead of waiting a whole interval`() = runTest {
        val sent = mutableListOf<Long>()
        var failFirst = true
        val keepAlive = CallKeepAlive(backgroundScope, StandardTestDispatcher(testScheduler)) { _, _ ->
            sent += testScheduler.currentTime
            if (failFirst) { failFirst = false; 0 } else 204
        }

        keepAlive.start(target, 5_000)
        runCurrent()
        advanceTimeBy(1_001)

        assertEquals(listOf(0L, 1_000L), sent)
    }

    @Test
    fun `should keep three tries inside a 20 s window after two failures in a row`() = runTest {
        val outcomes = ArrayDeque(listOf(0, 0, 0, 204))
        val succeededAt = mutableListOf<Long>()
        val keepAlive = CallKeepAlive(backgroundScope, StandardTestDispatcher(testScheduler)) { _, _ ->
            val status = outcomes.removeFirstOrNull() ?: 204
            if (status == 204) succeededAt += testScheduler.currentTime
            status
        }

        keepAlive.start(target, 5_000) // a 20 s grace window, as the server sends it
        runCurrent()
        advanceTimeBy(20_000)

        assertTrue("first success at ${succeededAt.firstOrNull()}", (succeededAt.firstOrNull() ?: Long.MAX_VALUE) < 20_000)
    }

    @Test
    fun `should send nothing after stop`() = runTest {
        val sent = mutableListOf<Long>()
        val keepAlive = CallKeepAlive(backgroundScope, StandardTestDispatcher(testScheduler)) { _, _ ->
            sent += testScheduler.currentTime
            204
        }

        keepAlive.start(target, 5_000)
        runCurrent()
        keepAlive.stop()
        advanceTimeBy(20_000)

        assertEquals(listOf(0L), sent)
    }

    // The engine re-applies on every foreground change; that must not restart the schedule.
    @Test
    fun `should keep its schedule when started again for the same call`() = runTest {
        val sent = mutableListOf<Long>()
        val keepAlive = CallKeepAlive(backgroundScope, StandardTestDispatcher(testScheduler)) { _, _ ->
            sent += testScheduler.currentTime
            204
        }

        keepAlive.start(target, 5_000)
        runCurrent()
        advanceTimeBy(2_000)
        keepAlive.start(target, 5_000)
        runCurrent()
        advanceTimeBy(3_001)

        assertEquals(listOf(0L, 5_000L), sent)
    }
}
