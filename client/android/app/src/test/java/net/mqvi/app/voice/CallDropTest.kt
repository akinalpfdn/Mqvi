package net.mqvi.app.voice

import org.junit.Assert.assertEquals
import org.junit.Test

class CallDropTest {
    private val direct = VoiceHost.Owner("c1", "app", "https://example.invalid", true, "end", 5000)
    private val movedHere = direct.copy(rejoinKey = "rejoin")
    private val group = movedHere.copy(groupId = "team")

    private fun check(expected: CallDrop, reason: String, owner: VoiceHost.Owner, awake: Boolean) =
        assertEquals("$reason awake=$awake", expected, CallDrop.of(reason, owner, awake))

    @Test
    fun `should let a call go as moved when the user's other device pushed the sleeping phone out`() =
        check(CallDrop.MOVED, "DUPLICATE_IDENTITY", direct, awake = false)

    @Test
    fun `should ask to come back when a call that moved here is pushed out`() =
        check(CallDrop.REJOIN, "DUPLICATE_IDENTITY", movedHere, awake = false)

    @Test
    fun `should end a sleeping phone's call on any other loss, moved here or not`() {
        for (owner in listOf(direct, movedHere)) {
            check(CallDrop.END, "UNKNOWN_REASON", owner, awake = false)
            for (awake in listOf(true, false)) {
                check(CallDrop.END, "ROOM_DELETED", owner, awake)
                check(CallDrop.END, "PARTICIPANT_REMOVED", owner, awake)
            }
        }
    }

    @Test
    fun `should leave the rejoin to a page that is awake`() {
        for (owner in listOf(direct, movedHere)) {
            check(CallDrop.PAGE, "DUPLICATE_IDENTITY", owner, awake = true)
            check(CallDrop.PAGE, "UNKNOWN_REASON", owner, awake = true)
        }
    }

    @Test
    fun `should ask for the group's room on every loss`() {
        for (reason in listOf("DUPLICATE_IDENTITY", "ROOM_DELETED", "UNKNOWN_REASON")) {
            for (awake in listOf(true, false)) check(CallDrop.REJOIN, reason, group, awake)
        }
    }
}
