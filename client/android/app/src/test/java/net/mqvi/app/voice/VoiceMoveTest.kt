package net.mqvi.app.voice

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** The server's move hand-over (server/services/voice_move_handover.go) as the engine reads it. */
class VoiceMoveTest {

    /** server voice_move_seal_test.go sealVector: what the server seals, the engine must open. */
    private val sealVector =
        "0102030405060708090a0b0cf5d2c45e2b8c68f9957ff4750c64b47c63a67cb0c3e749e60d38930efb1d3f62dfb989569ec8"

    /** server voice_move_auth_test.go: the key the server derives for user-1, and its MAC of moveVector. */
    private val keyVector = "9bff2dc96d5a46be312f50be4060f5bd126f99de76017ec8f84da8a544b568cc"
    private val macVector = "2de100267728657f1ed20751162d7cd3bdbd4816e2e1d51b2af5f477d84e5f5c"
    private val moveVector =
        """{"seq":7,"channel_id":"ch-b","server_id":"srv1","channel_name":"B","url":"wss://lk","token":"tok"}"""

    private val complete = """{"seq":1765440000123,"channel_id":"ch-b","server_id":"srv1","channel_name":"General",""" +
        """"url":"wss://lk.example","token":"jwt","e2ee_sealed":"$sealVector"}"""

    private fun sign(move: String, keyHex: String = keyVector): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(hexToBytes(keyHex)!!, "HmacSHA256"))
        return mac.doFinal(move.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
    }

    private fun envelope(move: String, mac: String = sign(move), v: Int = 3): ByteArray =
        JSONObject().put("v", v).put("move", move).put("mac", mac).toString().toByteArray(Charsets.UTF_8)

    @Test
    fun `should verify the server's MAC vector`() {
        assertTrue(MoveAuth.verifies(moveVector, macVector, keyVector))
        assertEquals(VoiceMove(7L, "ch-b", "srv1", "B", "wss://lk", "tok", null), VoiceMove.parse(envelope(moveVector, macVector), keyVector))
    }

    @Test
    fun `should read every field the engine joins with`() {
        val move = VoiceMove.parse(envelope(complete), keyVector)

        assertEquals(VoiceMove(1765440000123L, "ch-b", "srv1", "General", "wss://lk.example", "jwt", sealVector), move)
    }

    // A member can send a move too, and the SDK does not always say who sent it; only the server has the key.
    @Test
    fun `should refuse a move not signed with this user's key`() {
        val otherKey = "00".repeat(32)
        assertNull(VoiceMove.parse(envelope(complete, sign(complete, otherKey)), keyVector))
        assertNull(VoiceMove.parse(envelope(complete, mac = ""), keyVector))
        assertNull(VoiceMove.parse(envelope(complete.replace("ch-b", "ch-x"), sign(complete)), keyVector))
    }

    @Test
    fun `should follow nothing when the page gave no key`() {
        assertNull(VoiceMove.parse(envelope(complete), null))
    }

    @Test
    fun `should open the target's passphrase with the old room's, as the server sealed it`() {
        val move = VoiceMove.parse(envelope(complete), keyVector)?.withPassphraseFrom("old-room-passphrase")

        assertEquals("target-room-passphrase", move?.e2eePassphrase)
    }

    // After a server restart the room has a new passphrase and the engine still holds the old one. The
    // MAC proved the move; dropping it left a locked phone out of voice once the old room removed it.
    @Test
    fun `should follow a move whose passphrase does not open, without the passphrase`() {
        val move = VoiceMove.parse(envelope(complete), keyVector)!!

        for (held in listOf("another-room-passphrase", null)) {
            val followed = move.withPassphraseFrom(held)
            assertEquals("ch-b", followed.channelId)
            assertNull(followed.e2eePassphrase)
        }
    }

    @Test
    fun `should not open a passphrase sealed for another channel`() {
        val moved = complete.replace("\"channel_id\":\"ch-b\"", "\"channel_id\":\"ch-c\"")
        val move = VoiceMove.parse(envelope(moved), keyVector)

        assertNull(move?.withPassphraseFrom("old-room-passphrase")?.e2eePassphrase)
    }

    @Test
    fun `should follow a move without a passphrase as it is`() {
        val move = VoiceMove.parse(envelope("""{"seq":7,"channel_id":"ch-b","url":"wss://lk.example","token":"jwt"}"""), keyVector)

        assertSame(move, move?.withPassphraseFrom("old-room-passphrase"))
        assertNull(move?.e2eePassphrase)
    }

    @Test
    fun `should refuse a message missing anything needed to join`() {
        listOf(
            """{"channel_id":"ch-b","url":"wss://lk.example","token":"jwt"}""",
            """{"seq":7,"url":"wss://lk.example","token":"jwt"}""",
            """{"seq":7,"channel_id":"ch-b","token":"jwt"}""",
            """{"seq":7,"channel_id":"ch-b","url":"wss://lk.example"}""",
        ).forEach { json -> assertNull(json, VoiceMove.parse(envelope(json), keyVector)) }
    }

    @Test
    fun `should refuse another version and anything that is not JSON`() {
        assertNull(VoiceMove.parse(envelope(complete, v = 2), keyVector))
        assertNull(VoiceMove.parse(complete.toByteArray(Charsets.UTF_8), keyVector))
        assertNull(VoiceMove.parse("not json".toByteArray(Charsets.UTF_8), keyVector))
        assertNull(VoiceMove.parse(ByteArray(0), keyVector))
    }

    @Test
    fun `should keep the token and the passphrase out of its text form`() {
        val move = VoiceMove.parse(envelope(complete), keyVector)?.withPassphraseFrom("old-room-passphrase")

        assertFalse(move.toString().contains("jwt"))
        assertFalse(move.toString().contains("target-room-passphrase"))
    }
}
