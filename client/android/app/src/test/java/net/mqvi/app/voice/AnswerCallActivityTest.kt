package net.mqvi.app.voice

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import net.mqvi.app.voice.AnswerCallActivity.Step
import net.mqvi.app.voice.MicAccess.Status
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AnswerCallActivityTest {
    private fun next(started: Boolean = false, mic: Status = Status.PROMPT, asked: Boolean = false, ringing: Boolean = true,
                     ongoing: Boolean = false, locked: Boolean = false, canUnlock: Boolean = true) =
        AnswerCallActivity.nextStep(started, mic, asked, ringing, ongoing, locked, canUnlock)

    @Test
    fun answersAtOnceWithThePermissionLockedOrNot() {
        for (locked in listOf(false, true)) assertEquals(Step.ANSWER, next(mic = Status.GRANTED, locked = locked))
    }

    @Test
    fun asksBeforeItAnswersAndAfterTheUnlock() {
        assertEquals(Step.ASK, next())
        assertEquals(Step.UNLOCK, next(locked = true))
        // Before Android 8 no app can ask for the unlock: heard one way, the call is still answered.
        assertEquals(Step.ANSWER, next(locked = true, canUnlock = false))
    }

    @Test
    fun answersWhateverTheUserSaidButNotACallThatIsOver() {
        for (mic in Status.entries) {
            assertEquals(Step.ANSWER, next(mic = mic, asked = true))
            assertEquals(Step.LEAVE, next(mic = mic, asked = true, ringing = false))
        }
    }

    @Test
    fun answersWithoutAnUnlockWhenAndroidWouldNotAskAnyMore() {
        for (locked in listOf(false, true)) assertEquals(Step.ANSWER, next(mic = Status.DENIED, locked = locked))
    }

    @Test
    fun asksForNoCallThatEndedDuringTheUnlock() {
        for (locked in listOf(false, true)) assertEquals(Step.LEAVE, next(ringing = false, locked = locked))
        assertEquals(Step.LEAVE, next(mic = Status.DENIED, ringing = false))
    }

    @Test
    fun opensTheCallThatAHeadsetAnsweredDuringTheUnlockOrTheQuestion() {
        for (mic in Status.entries) assertEquals(Step.OPEN, next(mic = mic, asked = true, ringing = false, ongoing = true))
        assertEquals(Step.OPEN, next(ringing = false, ongoing = true))
    }

    @Test
    fun waitsForTheAnswerThatIsOnItsWay() {
        // The service has taken the notification: nothing rings any more.
        assertEquals(Step.ANSWER, next(started = true, asked = true, ringing = false))
    }

    @Test
    fun rotationDuringAnswerReusesTheServiceResult() = runTest {
        val attempt = AnswerCallActivity.Attempt()
        val first = launch(start = CoroutineStart.UNDISPATCHED) {
            attempt.awaitCall("a", { "a" }) {}
            error("The old window must not reopen the app")
        }
        first.cancelAndJoin()
        attempt.complete(true)
        assertTrue(attempt.awaitCall("a", { "a" }) { error("Answered twice") })
    }

    @Test
    fun onlyOpensTheCallThatWasSuccessfullyAnswered() = runTest {
        suspend fun opens(joined: Boolean, active: String?) =
            AnswerCallActivity.Attempt().awaitCall("a", { active }) { it.complete(joined) }

        assertTrue(opens(true, "a"))
        assertFalse(opens(false, "a"))
        assertFalse(opens(true, null))
        assertFalse(opens(true, "replacement"))
    }

    @Test
    fun missingServiceCallbackDoesNotLeaveTheWindowWaiting() = runTest {
        assertFalse(AnswerCallActivity.Attempt().awaitCall("a", { "a" }) {})
    }
}
