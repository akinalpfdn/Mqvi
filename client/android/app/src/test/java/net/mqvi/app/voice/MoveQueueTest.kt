package net.mqvi.app.voice

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The move queue against the sequences measured on 2026-12-13 (logcat + LiveKit journal): a join
 * stuck on a refused mic publish while the next move arrived, and two moves delivered 1 ms apart.
 */
class MoveQueueTest {

    private class Harness(scope: CoroutineScope) {
        val joins = mutableListOf<Long>()
        val moved = mutableListOf<Long>()
        val failed = mutableListOf<Long>()
        val cancelled = mutableListOf<Long>()
        // A join suspends until its gate opens, as the SDK's does on a refused publish.
        val gates = HashMap<Long, CompletableDeferred<Unit>>()
        val failures = HashMap<Long, Exception>()
        var running = 0
        var maxRunning = 0

        val queue = MoveQueue(
            scope,
            follow = { move ->
                joins += move.seq
                running++
                maxRunning = maxOf(maxRunning, running)
                try {
                    // A real join takes about half a second (measured 2026-12-13); a gate holds it longer.
                    gates[move.seq]?.await() ?: delay(JOIN_MS)
                    failures[move.seq]?.let { throw it }
                } catch (e: kotlinx.coroutines.CancellationException) {
                    cancelled += move.seq
                    throw e
                } finally {
                    running--
                }
            },
            onMoved = { moved += it.seq },
            onFailed = { move, _ -> failed += move.seq },
        )

        fun gate(seq: Long) = CompletableDeferred<Unit>().also { gates[seq] = it }
    }

    private companion object {
        const val JOIN_MS = 500L
    }

    private fun move(seq: Long) = VoiceMove(seq, "ch-$seq", "srv1", "C$seq", "wss://lk", "tok-$seq", null)

    private fun TestScope.harness() = Harness(this)

    @Test
    fun `should follow a move when no other is in progress`() = runTest {
        val h = harness()

        h.queue.offer(move(1))
        advanceUntilIdle()

        assertEquals(listOf(1L), h.moved)
    }

    @Test
    fun `should cancel a stuck join and follow the newer move when it arrives mid-join`() = runTest {
        val h = harness()
        h.gate(487) // never opens: the publish the server refused

        h.queue.offer(move(487))
        advanceUntilIdle()
        h.queue.offer(move(488))
        advanceUntilIdle()

        assertEquals(listOf(487L), h.cancelled)
        assertEquals(listOf(488L), h.moved)
    }

    @Test
    fun `should follow the second of two moves offered back to back`() = runTest {
        val h = harness()

        h.queue.offer(move(499))
        h.queue.offer(move(500))
        advanceUntilIdle()

        assertEquals(listOf(500L), h.moved)
    }

    @Test
    fun `should follow the newest of two moves offered back to back while a join runs`() = runTest {
        val h = harness()

        h.queue.offer(move(518))
        advanceTimeBy(100)
        h.queue.offer(move(519))
        h.queue.offer(move(520))
        advanceUntilIdle()

        assertEquals(listOf(520L), h.moved)
    }

    @Test
    fun `should never run two joins at once`() = runTest {
        val h = harness()
        h.gate(1)
        h.gate(2)

        h.queue.offer(move(1))
        advanceUntilIdle()
        h.queue.offer(move(2))
        advanceUntilIdle()
        h.queue.offer(move(3))
        advanceUntilIdle()

        assertEquals(1, h.maxRunning)
        assertEquals(listOf(3L), h.moved)
    }

    @Test
    fun `should drop a resend of the move in progress`() = runTest {
        val h = harness()
        val gate = h.gate(5)

        h.queue.offer(move(5))
        advanceUntilIdle()
        h.queue.offer(move(5))
        advanceUntilIdle()
        gate.complete(Unit)
        advanceUntilIdle()

        assertEquals(listOf(5L), h.joins)
        assertEquals(listOf(5L), h.moved)
    }

    @Test
    fun `should drop a move older than one already taken`() = runTest {
        val h = harness()

        h.queue.offer(move(9))
        advanceUntilIdle()
        h.queue.offer(move(8))
        advanceUntilIdle()

        assertEquals(listOf(9L), h.joins)
    }

    @Test
    fun `should report neither moved nor failed for a move a newer one cancelled`() = runTest {
        val h = harness()
        h.gate(1)

        h.queue.offer(move(1))
        advanceUntilIdle()
        h.queue.offer(move(2))
        advanceUntilIdle()

        assertEquals(listOf(2L), h.moved)
        assertEquals(emptyList<Long>(), h.failed)
    }

    @Test
    fun `should stop following when the page connects or leaves`() = runTest {
        val h = harness()
        h.gate(1)

        h.queue.offer(move(1))
        advanceUntilIdle()
        h.queue.clear()
        advanceUntilIdle()

        assertEquals(listOf(1L), h.cancelled)
        assertEquals(emptyList<Long>(), h.moved)
        assertEquals(emptyList<Long>(), h.failed)
    }

    @Test
    fun `should drop a resend of a move taken before the page connected`() = runTest {
        val h = harness()
        h.gate(1)

        h.queue.offer(move(1))
        advanceUntilIdle()
        h.queue.clear()
        h.queue.offer(move(1))
        advanceUntilIdle()

        assertEquals(listOf(1L), h.joins)
    }

    @Test
    fun `should report a failed move`() = runTest {
        val h = harness()
        h.failures[1] = IllegalStateException("could not connect")

        h.queue.offer(move(1))
        advanceUntilIdle()

        assertEquals(listOf(1L), h.failed)
    }

    @Test
    fun `should follow a move offered after an earlier one finished`() = runTest {
        val h = harness()

        h.queue.offer(move(1))
        advanceUntilIdle()
        h.queue.offer(move(2))
        advanceUntilIdle()

        assertEquals(listOf(1L, 2L), h.moved)
    }
}
