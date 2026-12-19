package net.mqvi.app.voice

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The microphone switched outside the join, one switch at a time (a refused publish holds 20 s, measured 2026-12-13). */
class SerialMicTest {

    private class FakeMic(var mayPublish: Boolean = true) {
        var isEnabled = false
        val calls = mutableListOf<Boolean>()
        var cancelled = 0
        var failNext = false
        // Each publish waits on the next gate, as a slow or refused one does.
        val gates = ArrayDeque<CompletableDeferred<Unit>>()

        val target = object : SerialMic.Target {
            override val mayPublish get() = this@FakeMic.mayPublish
            override val isEnabled get() = this@FakeMic.isEnabled
            override suspend fun setEnabled(enabled: Boolean) {
                calls += enabled
                if (failNext) {
                    failNext = false
                    throw IllegalStateException("publish failed")
                }
                try {
                    // A publish takes time even when it goes through; a gate holds it longer.
                    gates.removeFirstOrNull()?.await() ?: delay(100)
                } catch (e: kotlinx.coroutines.CancellationException) {
                    cancelled++
                    throw e
                }
                this@FakeMic.isEnabled = enabled
            }
        }
    }

    @Test
    fun `system mute gates a rejoin and never undoes a local mute`() = runTest {
        val mic = SerialMic(this) {}
        val room = FakeMic()
        mic.set(true)
        mic.block(true)
        mic.attach(room.target)
        advanceUntilIdle()
        assertTrue(mic.wanted)
        assertFalse(room.isEnabled)
        mic.block(false)
        advanceUntilIdle()
        assertTrue(room.isEnabled)
        mic.block(true)
        mic.set(false)
        mic.block(false)
        advanceUntilIdle()
        assertFalse(room.isEnabled)
        assertFalse(mic.wanted)
    }

    @Test
    fun `should record a switch made while joining and apply it once the room is in`() = runTest {
        val mic = SerialMic(this) {}
        val room = FakeMic()

        mic.set(true)
        advanceUntilIdle()
        mic.attach(room.target)
        advanceUntilIdle()

        assertTrue(room.isEnabled)
    }

    @Test
    fun `should apply only the last of the switches made during a slow publish`() = runTest {
        val mic = SerialMic(this) {}
        val room = FakeMic()
        val slow = CompletableDeferred<Unit>().also { room.gates += it }
        mic.attach(room.target)

        mic.set(true)
        advanceUntilIdle()
        mic.set(false)
        mic.set(true)
        mic.set(false)
        slow.complete(Unit)
        advanceUntilIdle()

        assertEquals(listOf(true, false), room.calls)
        assertFalse(room.isEnabled)
    }

    @Test
    fun `should not publish without the permission and publish once it comes back`() = runTest {
        val mic = SerialMic(this) {}
        val room = FakeMic(mayPublish = false)
        mic.attach(room.target)

        mic.set(true)
        advanceUntilIdle()
        val beforeGrant = room.calls.toList()
        room.mayPublish = true
        mic.refresh()
        advanceUntilIdle()

        assertEquals(emptyList<Boolean>(), beforeGrant)
        assertTrue(room.isEnabled)
    }

    @Test
    fun `should mute without the permission`() = runTest {
        val mic = SerialMic(this) {}
        val room = FakeMic(mayPublish = false).apply { isEnabled = true }
        mic.attach(room.target)

        mic.set(false)
        advanceUntilIdle()

        assertFalse(room.isEnabled)
    }

    @Test
    fun `should abandon a stuck publish when the room goes`() = runTest {
        val mic = SerialMic(this) {}
        val room = FakeMic().apply { gates += CompletableDeferred() }
        mic.attach(room.target)

        mic.set(true)
        advanceUntilIdle()
        mic.detach()
        advanceUntilIdle()

        assertEquals(1, room.cancelled)
    }

    @Test
    fun `should switch the new room and leave the old one when attached elsewhere mid-publish`() = runTest {
        val mic = SerialMic(this) {}
        val old = FakeMic().apply { gates += CompletableDeferred() }
        val next = FakeMic()
        mic.set(true)
        mic.attach(old.target)
        advanceUntilIdle()

        mic.attach(next.target)
        advanceUntilIdle()

        assertEquals(1, old.cancelled)
        assertTrue(next.isEnabled)
    }

    @Test
    fun `should settle only after the switch is done`() = runTest {
        val mic = SerialMic(this) {}
        val gate = CompletableDeferred<Unit>()
        val room = FakeMic().apply { gates += gate }
        mic.attach(room.target)
        var settled = false

        mic.set(true)
        launch { mic.settled(); settled = true }
        advanceUntilIdle()
        val beforePublish = settled
        gate.complete(Unit)
        advanceUntilIdle()

        assertFalse(beforePublish)
        assertTrue(settled)
    }

    @Test
    fun `should go on after a failed switch`() = runTest {
        val errors = mutableListOf<Exception>()
        val mic = SerialMic(this) { errors += it }
        val room = FakeMic().apply { failNext = true }
        mic.attach(room.target)

        mic.set(true)
        advanceUntilIdle()
        mic.refresh()
        advanceUntilIdle()

        assertEquals(1, errors.size)
        assertTrue(room.isEnabled)
    }
}
