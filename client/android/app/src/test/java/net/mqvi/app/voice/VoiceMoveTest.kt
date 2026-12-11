package net.mqvi.app.voice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

/** The server's move hand-over (server/services/voice_move_handover.go moveHandoverMessage) as the engine reads it. */
class VoiceMoveTest {

    private fun bytes(json: String) = json.toByteArray(Charsets.UTF_8)

    /** server voice_move_seal_test.go sealVector: what the server seals, the engine must open. */
    private val sealVector =
        "0102030405060708090a0b0cf5d2c45e2b8c68f9957ff4750c64b47c63a67cb0c3e749e60d38930efb1d3f62dfb989569ec8"

    private val complete = """{"v":2,"seq":1765440000123,"channel_id":"ch-b","server_id":"srv1","channel_name":"General",""" +
        """"url":"wss://lk.example","token":"jwt","e2ee_sealed":"$sealVector"}"""

    @Test
    fun `should read every field the engine joins with`() {
        val move = VoiceMove.parse(bytes(complete))

        assertEquals(VoiceMove(1765440000123L, "ch-b", "srv1", "General", "wss://lk.example", "jwt", sealVector), move)
    }

    @Test
    fun `should open the target's passphrase with the old room's, as the server sealed it`() {
        val move = VoiceMove.parse(bytes(complete))?.withPassphraseFrom("old-room-passphrase")

        assertEquals("target-room-passphrase", move?.e2eePassphrase)
    }

    @Test
    fun `should not follow a move whose passphrase does not open with this room's`() {
        val move = VoiceMove.parse(bytes(complete))

        assertNull(move?.withPassphraseFrom("another-room-passphrase"))
        assertNull(move?.withPassphraseFrom(null))
    }

    @Test
    fun `should not open a passphrase sealed for another channel`() {
        val move = VoiceMove.parse(bytes(complete.replace("\"channel_id\":\"ch-b\"", "\"channel_id\":\"ch-c\"")))

        assertNull(move?.withPassphraseFrom("old-room-passphrase"))
    }

    @Test
    fun `should follow a move without a passphrase as it is`() {
        val move = VoiceMove.parse(bytes("""{"v":2,"seq":7,"channel_id":"ch-b","url":"wss://lk.example","token":"jwt"}"""))

        assertSame(move, move?.withPassphraseFrom("old-room-passphrase"))
        assertNull(move?.e2eePassphrase)
    }

    @Test
    fun `should refuse a message missing anything needed to join`() {
        listOf(
            """{"v":2,"channel_id":"ch-b","url":"wss://lk.example","token":"jwt"}""",
            """{"v":2,"seq":7,"url":"wss://lk.example","token":"jwt"}""",
            """{"v":2,"seq":7,"channel_id":"ch-b","token":"jwt"}""",
            """{"v":2,"seq":7,"channel_id":"ch-b","url":"wss://lk.example"}""",
        ).forEach { json -> assertNull(json, VoiceMove.parse(bytes(json))) }
    }

    @Test
    fun `should refuse another version and anything that is not JSON`() {
        assertNull(VoiceMove.parse(bytes(complete.replace("\"v\":2", "\"v\":1"))))
        assertNull(VoiceMove.parse(bytes("not json")))
        assertNull(VoiceMove.parse(ByteArray(0)))
    }

    @Test
    fun `should keep the token and the passphrase out of its text form`() {
        val move = VoiceMove.parse(bytes(complete))?.withPassphraseFrom("old-room-passphrase")

        assertFalse(move.toString().contains("jwt"))
        assertFalse(move.toString().contains("target-room-passphrase"))
    }
}
