package net.mqvi.app.voice

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class DirectCallsTest {
    private val dm = DirectCalls.Call("one", caller = false, video = true, name = "A")
    private val next = DirectCalls.Call("two", caller = true, video = false, name = "B")
    private val ends = mutableListOf<String>()
    private val localEnds = mutableListOf<String>()
    private val audio = mutableListOf<Pair<String, Boolean>>()
    private val platform = Platform()

    private class Platform : DirectCalls.Platform {
        val sessions = mutableListOf<Session>()
        var refuse = false
        override suspend fun register(call: DirectCalls.Call, events: DirectCalls.Events) {
            if (refuse) error("Service unavailable")
            val session = Session(call, events)
            sessions += session
            session.done.await()
        }
    }

    private class Session(val call: DirectCalls.Call, val events: DirectCalls.Events) : DirectCalls.Control {
        val done = CompletableDeferred<Unit>()
        val activation = CompletableDeferred<Boolean>()
        var activations = 0
        var disconnects = 0
        override val routes = object : AudioRoute.CallPort {
            override var followSystem = false
            override fun start(refresh: () -> Unit) {}
            override fun read() = AudioRoute.Reading(emptyList(), null)
            override fun prefer(kind: AudioRoute.Kind?, retry: Boolean) {}
            override fun stop() {}
        }

        override suspend fun activate(): Boolean {
            activations++
            return activation.await()
        }

        override suspend fun disconnect() {
            disconnects++
            done.complete(Unit)
        }
    }

    private fun calls(scope: kotlinx.coroutines.CoroutineScope) = DirectCalls(scope, platform, { id, local ->
        ends += id
        if (local) localEnds += id
    }) {
        id, muted -> audio += id to muted
    }

    @Test fun headsetAnswerWaitsForApprovalAndReusesRingingControl() = runTest {
        val calls = calls(this)
        var answers = 0
        calls.ring(dm, 5000, { answers++; true }, { fail() })
        runCurrent()
        val s = platform.sessions.single()
        s.events.ready(s)
        s.events.mute(true)
        runCurrent()
        assertTrue(s.events.answer())
        assertTrue(s.events.answer())
        calls.answering(dm.id)
        calls.cancelRing(dm.id)
        advanceTimeBy(6000)
        assertEquals(1, answers)
        assertTrue(audio.isEmpty())
        assertEquals(0, s.activations)
        val approved = async { calls.connect(dm.copy(video = false)) }
        runCurrent()
        assertEquals(1, s.activations)
        assertEquals(listOf(dm.id to true), audio)
        s.activation.complete(true)
        assertSame(s.routes, approved.await())
        assertTrue(s.routes.followSystem)
        assertEquals(1, platform.sessions.size)
        s.events.disconnected()
        s.done.complete(Unit)
        assertEquals(listOf(dm.id), ends)
    }

    @Test fun notificationAnswerReplaysOnlyTheCurrentSystemMuteToTheAdoptingPage() = runTest {
        val calls = calls(this)
        calls.ring(dm, 5000, { true }, { fail() })
        runCurrent()
        val s = platform.sessions.single()
        s.events.ready(s)
        assertTrue(s.events.answer())
        s.events.mute(true)
        assertTrue(audio.isEmpty())
        val joined = async { calls.connect(dm) }
        runCurrent()
        s.activation.complete(true)
        assertSame(s.routes, joined.await())

        // The resume replay can precede adoption. The page needs the state again on claim.
        calls.replayMute(dm.id)
        audio.clear()
        calls.replayMute(next.id)
        assertTrue(audio.isEmpty())
        calls.replayMute(dm.id)
        assertEquals(listOf(dm.id to true), audio)
        s.events.mute(false)
        audio.clear()
        calls.replayMute(dm.id)
        assertEquals(listOf(dm.id to false), audio)
        calls.end(dm.id)
        calls.replayMute(dm.id)
        assertEquals(1, audio.size)
    }

    @Test fun pageAnswerBeforeReadyDoesNotSpendNotificationGrant() = runTest {
        val calls = calls(this)
        calls.ring(dm, 1000, { error("second answer") }, { fail() })
        calls.answering(dm.id)
        val approved = async { calls.connect(dm) }
        runCurrent()
        val s = platform.sessions.single()
        assertTrue(s.events.answer())
        s.events.ready(s)
        s.activation.complete(true)
        assertSame(s.routes, approved.await())
        assertFalse(s.routes.followSystem)
        advanceTimeBy(31000)
        assertTrue(ends.isEmpty())
        calls.end(dm.id)
    }

    @Test fun rejectionIsNotAHangupAndRemoteCancellationIsNotARejection() = runTest {
        val calls = calls(this)
        var declines = 0
        calls.ring(dm, 5000, { false }, { declines++ })
        runCurrent()
        val first = platform.sessions.single()
        first.events.ready(first)
        first.events.mute(true)
        first.events.disconnected()
        first.events.disconnected()
        first.done.complete(Unit)
        calls.ring(dm.copy(id = "new"), 5000, { false }, { declines++ })
        runCurrent()
        val second = platform.sessions.last()
        second.events.ready(second)
        second.events.mute(true)
        calls.cancelRing("new")
        assertFalse(second.events.answer())
        second.events.disconnected()
        runCurrent()
        assertEquals(1, declines)
        assertEquals(1, second.disconnects)
        // A ringing DM cannot activate its audio or silence an existing channel.
        assertEquals(0, first.activations + second.activations)
        assertTrue(audio.isEmpty())
        assertTrue(ends.isEmpty())
    }

    @Test fun hangupWhileAnsweringCancelsThePendingJoin() = runTest {
        val calls = calls(this)
        calls.ring(dm, 5000, { true }, { fail() })
        runCurrent()
        val s = platform.sessions.single()
        assertTrue(s.events.answer())
        s.events.disconnected()
        s.events.disconnected()
        s.events.ready(s)
        runCurrent()
        assertEquals(0, s.activations)
        assertEquals(1, s.disconnects)
        assertEquals(listOf(dm.id), ends)
        assertEquals(listOf(dm.id), localEnds)
    }

    @Test fun remoteDisconnectAndServiceTimeoutAreNotLocalHangups() = runTest {
        val calls = calls(this)
        for (id in listOf("remote", "timeout")) {
            calls.ring(dm.copy(id = id), 5000, { true }, { fail() })
            runCurrent()
            val s = platform.sessions.last()
            s.events.ready(s)
            assertTrue(s.events.answer())
            if (id == "remote") s.events.disconnected(reject = false)
            advanceTimeBy(31000)
            s.done.complete(Unit)
        }
        assertEquals(listOf("remote", "timeout"), ends)
        assertTrue(localEnds.isEmpty())
    }

    @Test fun bindingRevocationRetiresInvitationsButPreservesAnApprovedRoom() = runTest {
        val calls = calls(this)
        for (id in listOf("ring", "answer")) {
            calls.ring(dm.copy(id = id), 5000, { true }, { fail("declined on other devices") })
            runCurrent()
            val s = platform.sessions.last()
            if (id == "answer") assertTrue(s.events.answer())
            calls.clearInvitation()
            assertFalse(s.events.answer())
            s.events.ready(s)
            runCurrent()
            assertEquals(1, s.disconnects)
        }
        val approved = async { calls.connect(dm) }
        runCurrent()
        val s = platform.sessions.last()
        calls.clearInvitation()
        s.events.ready(s)
        s.activation.complete(true)
        assertSame(s.routes, approved.await())
        assertTrue(ends.isEmpty())
        calls.end(dm.id)
    }

    @Test fun otherDeviceWinningDuringPageAnswerReleasesTelecomWithoutHangingUp() = runTest {
        val calls = calls(this)
        calls.ring(dm, 5000, { true }, { fail() })
        runCurrent()
        val s = platform.sessions.single()
        s.events.ready(s)
        calls.answering(dm.id)
        calls.cancelRing("stale", pageOnly = true)
        assertTrue(s.events.answer())
        calls.cancelRing(dm.id, pageOnly = true)
        calls.ring(dm.copy(id = "next"), 5000, { true }, { fail() })
        runCurrent()
        val replacement = platform.sessions.last()
        assertEquals("next", replacement.call.id)
        replacement.events.ready(replacement)
        advanceTimeBy(31000)
        assertEquals(1, s.disconnects)
        assertTrue(ends.isEmpty())
    }

    @Test fun expiredOrReplacedRingCannotAnswerOrEndTheNextCall() = runTest {
        val calls = calls(this)
        calls.ring(dm, 300, { error("late answer") }, { fail() })
        runCurrent()
        val first = platform.sessions.single()
        calls.ring(dm.copy(id = "new"), 600, { error("expired") }, { fail() })
        runCurrent()
        val second = platform.sessions.last()
        first.events.ready(first)
        second.events.ready(second)
        assertFalse(first.events.answer())
        advanceTimeBy(400)
        assertEquals(0, second.disconnects)
        advanceTimeBy(300)
        assertFalse(second.events.answer())
        assertEquals(1, second.disconnects)
        assertTrue(ends.isEmpty())
    }

    @Test fun failedBackgroundStartAllowsSubsequentOnScreenAnswer() = runTest {
        val calls = calls(this)
        calls.ring(dm, 1000, { false }, { fail() })
        runCurrent()
        val first = platform.sessions.single()
        first.events.ready(first)
        assertFalse(first.events.answer())
        val approved = async { calls.connect(dm) }
        runCurrent()
        val second = platform.sessions.last()
        second.events.ready(second)
        second.activation.complete(true)
        assertSame(second.routes, approved.await())
        assertEquals(1, first.disconnects)
        assertTrue(ends.isEmpty())
        calls.end(dm.id)
    }

    @Test fun failedRegistrationStillAllowsNormalMediaJoin() = runTest {
        val calls = calls(this)
        platform.refuse = true
        calls.ring(dm, 1000, { false }, { fail() })
        runCurrent()
        platform.refuse = false
        calls.answering(dm.id)
        assertNull(calls.connect(dm))
        advanceTimeBy(31000)
        assertTrue(ends.isEmpty())
        assertTrue(platform.sessions.isEmpty())
        calls.end(dm.id)
    }

    @Test fun replacementClosesDelayedRegistrationWithoutTouchingNewCall() = runTest {
        val calls = calls(this)
        val first = async { calls.connect(dm) }
        runCurrent()
        val second = async { calls.connect(next) }
        runCurrent()
        val (a, b) = platform.sessions
        a.events.ready(a)
        a.events.mute(true)
        a.events.disconnected()
        b.events.ready(b)
        b.activation.complete(true)
        assertNull(first.await())
        assertSame(b.routes, second.await())
        assertEquals(next, b.call)
        assertEquals(1, a.disconnects)
        assertEquals(0, a.activations)
        assertTrue(audio.isEmpty())
        assertTrue(ends.isEmpty())
        calls.end(dm.id)
        calls.end(next.id)
        calls.end(next.id)
        runCurrent()
        assertEquals(1, b.disconnects)
    }

    @Test fun unexpectedHoldEndsOnlyTheCurrentCallAndCannotResumeIt() = runTest {
        val calls = calls(this)
        val pending = async { calls.connect(dm) }
        runCurrent()
        val s = platform.sessions.single()
        s.events.ready(s)
        s.activation.complete(true)
        assertSame(s.routes, pending.await())
        s.events.mute(true)
        calls.replayMute(dm.id)
        assertEquals(listOf(dm.id to true, dm.id to true), audio)
        assertTrue(ends.isEmpty())

        s.events.inactive()
        s.events.inactive()
        s.events.disconnected()
        runCurrent()
        assertEquals(1, s.disconnects)
        assertEquals(listOf(dm.id), ends)
        assertTrue(localEnds.isEmpty())

        val replacement = async { calls.connect(next) }
        runCurrent()
        val other = platform.sessions.last()
        other.events.ready(other)
        other.activation.complete(true)
        assertSame(other.routes, replacement.await())
        s.events.inactive()
        s.events.mute(false)
        assertEquals(2, audio.size)
        assertEquals(0, other.disconnects)
        assertEquals(listOf(dm.id), ends)
        calls.end(next.id)
    }

    @Test fun inactiveDuringAnswerOrActivationRetiresOnlyThatSession() = runTest {
        val calls = calls(this)
        calls.ring(dm, 5000, { true }, { fail() })
        runCurrent()
        val first = platform.sessions.single()
        first.events.ready(first)
        first.events.inactive()
        assertTrue(first.events.answer())
        first.events.inactive()
        val pending = async { calls.connect(next) }
        runCurrent()
        val second = platform.sessions.last()
        second.events.ready(second)
        runCurrent()
        second.events.inactive()
        second.activation.complete(true)
        assertNull(pending.await())
        runCurrent()
        assertEquals(listOf(dm.id, next.id), ends)
        assertTrue(localEnds.isEmpty())
        assertEquals(1, first.disconnects)
        assertEquals(1, second.disconnects)
    }

    @Test fun rejoinUsesOneSystemCallAndRemoteDisconnectEndsItOnce() = runTest {
        val calls = calls(this)
        val first = async { calls.connect(dm) }
        val second = async { calls.connect(dm) }
        runCurrent()
        val s = platform.sessions.single()
        s.events.ready(s)
        s.activation.complete(true)
        assertSame(s.routes, first.await())
        assertSame(s.routes, second.await())
        assertSame(s.routes, calls.connect(dm))
        assertEquals(1, s.activations)
        s.events.mute(false)
        s.events.mute(true)
        s.events.disconnected()
        s.events.mute(false)
        s.done.complete(Unit)
        runCurrent()
        assertEquals(listOf(dm.id to false, dm.id to true), audio)
        assertEquals(listOf(dm.id), ends)
        assertEquals(0, s.disconnects)
    }

    @Test fun unsupportedPlatformKeepsTheRoomAndDoesNotRetryOnReconnect() = runTest {
        val calls = calls(this)
        platform.refuse = true
        assertNull(calls.connect(dm))
        platform.refuse = false
        assertNull(calls.connect(dm))
        assertTrue(platform.sessions.isEmpty())
        assertTrue(ends.isEmpty())
    }

    @Test fun lateCallbacksCannotTakeOverTheFallbackRoom() = runTest {
        val calls = calls(this)
        val pending = async { calls.connect(dm) }
        runCurrent()
        val s = platform.sessions.single()
        s.done.complete(Unit)
        assertNull(pending.await())
        s.events.ready(s)
        s.events.mute(true)
        s.events.inactive()
        s.events.disconnected()
        runCurrent()
        assertEquals(1, s.disconnects)
        assertEquals(0, s.activations)
        assertTrue(audio.isEmpty())
        assertTrue(ends.isEmpty())
        assertNull(calls.connect(dm))
    }

    @Test fun cancelledActivationDoesNotStrandTheCaller() = runTest {
        val calls = calls(this)
        val pending = async { calls.connect(dm) }
        runCurrent()
        val s = platform.sessions.single()
        s.events.ready(s)
        s.activation.cancel()
        assertNull(pending.await())
        runCurrent()
        assertEquals(listOf(dm.id), ends)
        assertEquals(1, s.disconnects)
    }

    @Test fun hangupDuringActivationDoesNotReopenAudio() = runTest {
        val calls = calls(this)
        val pending = async { calls.connect(dm) }
        runCurrent()
        val s = platform.sessions.single()
        s.events.ready(s)
        runCurrent()
        calls.end(dm.id)
        s.activation.complete(true)
        runCurrent()
        assertNull(pending.await())
        assertEquals(1, s.disconnects)
        assertTrue(ends.isEmpty())
    }

    @Test fun refusedActivationEndsTheRegisteredCall() = runTest {
        val calls = calls(this)
        val pending = async { calls.connect(dm) }
        runCurrent()
        val s = platform.sessions.single()
        s.events.ready(s)
        s.activation.complete(false)
        runCurrent()
        assertNull(pending.await())
        assertEquals(listOf(dm.id), ends)
        assertEquals(1, s.disconnects)
    }

    @Test fun systemDisconnectBeforeReadyCannotBecomeALocalFallback() = runTest {
        val calls = calls(this)
        val pending = async { calls.connect(dm) }
        runCurrent()
        val s = platform.sessions.single()
        s.events.disconnected()
        s.events.ready(s)
        runCurrent()
        assertEquals(listOf(dm.id), ends)
        assertNull(pending.await())
        assertEquals(0, s.activations)
        assertEquals(1, s.disconnects)
    }
}
