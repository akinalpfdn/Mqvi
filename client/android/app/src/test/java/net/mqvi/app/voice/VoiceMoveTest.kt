package net.mqvi.app.voice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** The server's move hand-over (server/services/voice_move_handover.go moveHandoverMessage) as the engine reads it. */
class VoiceMoveTest {

    private fun bytes(json: String) = json.toByteArray(Charsets.UTF_8)

    private val complete = """{"v":1,"seq":1765440000123,"channel_id":"ch-b","server_id":"srv1","channel_name":"General",""" +
        """"url":"wss://lk.example","token":"jwt","e2ee_passphrase":"secret"}"""

    @Test
    fun `should read every field the engine joins with`() {
        val move = VoiceMove.parse(bytes(complete))

        assertEquals(VoiceMove(1765440000123L, "ch-b", "srv1", "General", "wss://lk.example", "jwt", "secret"), move)
    }

    @Test
    fun `should leave the passphrase out when the target room has none`() {
        val move = VoiceMove.parse(bytes("""{"v":1,"seq":7,"channel_id":"ch-b","url":"wss://lk.example","token":"jwt"}"""))

        assertNull(move?.e2eePassphrase)
        assertEquals("ch-b", move?.channelId)
    }

    @Test
    fun `should refuse a message missing anything needed to join`() {
        listOf(
            """{"v":1,"channel_id":"ch-b","url":"wss://lk.example","token":"jwt"}""",
            """{"v":1,"seq":7,"url":"wss://lk.example","token":"jwt"}""",
            """{"v":1,"seq":7,"channel_id":"ch-b","token":"jwt"}""",
            """{"v":1,"seq":7,"channel_id":"ch-b","url":"wss://lk.example"}""",
        ).forEach { json -> assertNull(json, VoiceMove.parse(bytes(json))) }
    }

    @Test
    fun `should refuse another version and anything that is not JSON`() {
        assertNull(VoiceMove.parse(bytes(complete.replace("\"v\":1", "\"v\":2"))))
        assertNull(VoiceMove.parse(bytes("not json")))
        assertNull(VoiceMove.parse(ByteArray(0)))
    }

    @Test
    fun `should keep the token out of its text form`() {
        val move = VoiceMove.parse(bytes(complete))

        assertFalse(move.toString().contains("jwt"))
        assertFalse(move.toString().contains("secret"))
    }
}
