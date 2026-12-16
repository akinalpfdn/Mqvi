package net.mqvi.app.voice

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AnswerCallActivityTest {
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
