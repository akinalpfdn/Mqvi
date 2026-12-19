package net.mqvi.app.voice

import kotlinx.coroutines.test.runTest
import net.mqvi.app.voice.AudioRoute.Device
import net.mqvi.app.voice.AudioRoute.Kind
import org.junit.Assert.*
import org.junit.Test

class AudioRouteTest {
    private val speaker = Device(Kind.SPEAKER)
    private val wired = Device(Kind.WIRED)
    private val receiver = Device(Kind.EARPIECE)
    private val buds = Device(Kind.BLUETOOTH, "Buds", "a".repeat(64))

    private class Room(vararg initial: Device) : AudioRoute.CallPort {
        override var followSystem = false
        var reading = AudioRoute.Reading(initial.toList(), initial.firstOrNull()?.kind, initial.firstOrNull()?.key)
        lateinit var notify: () -> Unit
        val writes = mutableListOf<Kind?>()
        var stopped = false
        var refuse = false
        override fun start(refresh: () -> Unit) { stopped = false; notify = refresh }
        override fun read() = reading
        var retries = 0
        override fun prefer(kind: Kind?, retry: Boolean) {
            check(!stopped && !refuse)
            if (retry) retries++
            writes += kind
        }
        override fun stop() { stopped = true }
        fun update(current: Device?, vararg list: Device) {
            reading = AudioRoute.Reading(list.toList(), current?.kind, current?.key)
            notify()
        }
    }

    private val saved = mutableListOf<String?>()
    private val events = mutableListOf<AudioRoute.State>()
    private val results = mutableListOf<String?>()

    private fun AudioRoute.pick(kind: String) {
        val option = state.devices.single { it.kind == kind }
        select(option.id, state.generation, state.revision) { results += it }
    }

    @Test fun proximityFollowsConfirmedOutputWhileSwitchingAndOnHeadsetReturn() = runTest {
        val routes = AudioRoute(this, "earpiece", saved::add, events::add)
        val room = Room(speaker, receiver, buds)
        routes.attach(room)
        assertFalse(events.last().usesEarpiece)
        routes.pick("earpiece")
        assertFalse(events.last().usesEarpiece)
        room.update(receiver, speaker, receiver, buds)
        assertTrue(events.last().usesEarpiece)
        routes.pick("bluetooth")
        assertTrue(events.last().usesEarpiece)
        room.update(buds, speaker, receiver, buds)
        assertFalse(events.last().usesEarpiece)
        room.update(receiver, speaker, receiver)
        assertTrue(events.last().usesEarpiece)
        room.update(buds, speaker, receiver, buds)
        assertFalse(events.last().usesEarpiece)
        room.update(wired, speaker, receiver, wired)
        assertFalse(events.last().usesEarpiece)
    }

    @Test fun proximityReleasesOnUnknownOutputReplacementAndDetach() = runTest {
        val routes = AudioRoute(this, null, saved::add, events::add)
        val room = Room(receiver, speaker)
        routes.attach(room)
        assertTrue(events.last().usesEarpiece)
        room.update(null, speaker, receiver)
        assertFalse(events.last().usesEarpiece)
        room.update(receiver, receiver, speaker)
        assertTrue(events.last().usesEarpiece)
        val next = Room().apply { followSystem = true }
        routes.attach(next)
        room.notify()
        assertFalse(events.last().usesEarpiece)
        next.update(receiver, receiver, speaker)
        assertTrue(events.last().usesEarpiece)
        routes.detach()
        next.notify()
        assertFalse(events.last().usesEarpiece)
    }

    @Test fun headsetAnswerIgnoresSavedSpeakerThroughHotplugAndRejoinForThisCallOnly() = runTest {
        val routes = AudioRoute(this, "speaker", saved::add, events::add)
        val port = Room().apply { followSystem = true }
        routes.attach(port)
        port.update(buds, buds, speaker)
        port.update(receiver, receiver, speaker)
        port.update(buds, buds, speaker)
        routes.attach(port)
        assertTrue(port.writes.isEmpty())
        assertEquals("automatic", routes.state.preferredKind)
        assertTrue(saved.isEmpty())
        val next = Room(buds, speaker)
        routes.attach(next)
        assertEquals(listOf(Kind.SPEAKER), next.writes)
    }

    @Test fun onlyConfirmedManualChoiceOverridesHeadsetAnswer() = runTest {
        val routes = AudioRoute(this, "speaker", saved::add, events::add)
        val port = Room(buds, speaker, receiver).apply { followSystem = true }
        routes.attach(port)
        port.refuse = true
        routes.pick("speaker")
        assertTrue(port.followSystem)
        assertTrue(saved.isEmpty())
        port.refuse = false
        routes.pick("earpiece")
        port.update(receiver, buds, speaker, receiver)
        assertFalse(port.followSystem)
        assertEquals(listOf("earpiece"), saved)
        routes.attach(port)
        assertEquals(Kind.EARPIECE, port.writes.last())
    }

    @Test fun automaticStartsWithoutWritesAndTabletOmitsReceiver() = runTest {
        val routes = AudioRoute(this, "bad data", saved::add, events::add)
        assertEquals("idle", routes.state.status)
        val room = Room()
        routes.attach(room)
        assertEquals("waiting", routes.state.status)
        room.update(speaker, speaker)
        assertEquals(listOf("automatic", "speaker"), routes.state.devices.map { it.kind })
        assertEquals("automatic", routes.state.preferredId)
        assertEquals(routes.state.devices.last().id, routes.state.currentId)
        val count = events.size
        routes.refresh()
        assertEquals(count, events.size)
        assertTrue(room.writes.isEmpty())
        assertTrue(saved.isEmpty())
    }

    @Test fun restoreBeforeColdJoinAndAcrossRoomChanges() = runTest {
        val routes = AudioRoute(this, "earpiece", saved::add, events::add)
        val cold = Room()
        routes.attach(cold)
        assertEquals(listOf(Kind.EARPIECE), cold.writes)
        cold.update(receiver, speaker, receiver)
        routes.pick("speaker")
        assertTrue(saved.isEmpty())
        cold.update(speaker, speaker, receiver)
        assertEquals(listOf("speaker"), saved)
        val channel = Room(receiver, speaker)
        routes.attach(channel)
        assertTrue(cold.stopped)
        assertEquals(listOf(Kind.SPEAKER), channel.writes)
        val before = routes.state
        cold.update(receiver, receiver)
        assertEquals(before, routes.state)
        routes.detach()
        assertTrue(channel.stopped)
        assertNull(routes.state.currentId)
        assertEquals("speaker", routes.state.preferredKind)
    }

    @Test fun unplugUsesAutomaticThenRestoresOnlyMatchingBluetooth() = runTest {
        val room = Room(buds, speaker)
        val routes = AudioRoute(this, null, saved::add, events::add)
        routes.attach(room)
        routes.pick("bluetooth")
        assertEquals(buds.preference, saved.single())
        assertFalse(routes.state.toString().contains(buds.key!!))
        room.update(speaker, speaker)
        assertNull(routes.state.preferredId)
        assertEquals("bluetooth", routes.state.preferredKind)
        val other = buds.copy(key = "b".repeat(64))
        room.update(other, other, speaker)
        assertNull(routes.state.preferredId)
        assertEquals(listOf(Kind.BLUETOOTH, null), room.writes)
        val renamed = buds.copy(name = "Renamed")
        room.update(renamed, renamed, speaker)
        assertEquals(Kind.BLUETOOTH, room.writes.last())
        assertEquals(routes.state.preferredId, routes.state.currentId)
        assertEquals(1, saved.size)
    }

    @Test fun unidentifiableBluetoothIsOnlySelectedUntilDisconnect() = runTest {
        val anonymous = buds.copy(key = null)
        val room = Room(anonymous, speaker)
        val routes = AudioRoute(this, "speaker", saved::add, events::add)
        routes.attach(room)
        routes.pick("bluetooth")
        assertEquals("bluetooth", routes.state.preferredKind)
        assertTrue(saved.isEmpty())
        room.update(speaker, speaker)
        room.update(anonymous, anonymous, speaker)
        assertEquals("automatic", routes.state.preferredKind)
        assertNull(room.writes.last())
        routes.detach()
        assertEquals("speaker", routes.state.preferredKind)
        val next = Room(anonymous, speaker)
        routes.attach(next)
        assertEquals(Kind.SPEAKER, next.writes.last())
        assertTrue(saved.isEmpty())
    }

    @Test fun onlyExplicitAutomaticClearsDurablePreferenceAfterTemporaryChoice() = runTest {
        val anonymous = buds.copy(key = null)
        val room = Room(anonymous, speaker)
        val routes = AudioRoute(this, "speaker", saved::add, events::add)
        routes.attach(room)
        routes.pick("bluetooth")
        routes.pick("automatic")
        assertNull(saved.single())
        routes.detach()
        assertEquals("automatic", routes.state.preferredKind)
    }

    @Test fun retriesWhenPriorityWasAlreadySetButPhysicalOutputNeverFollowed() = runTest {
        val room = Room(speaker, receiver)
        val routes = AudioRoute(this, "earpiece", saved::add, events::add)
        routes.attach(room)
        routes.pick("earpiece")
        testScheduler.advanceUntilIdle()
        assertEquals("failed", results.single())
        assertTrue(saved.isEmpty())
        val attempts = room.writes.size
        routes.pick("earpiece")
        assertEquals(attempts + 1, room.writes.size)
        assertEquals(2, room.retries)
        room.update(receiver, speaker, receiver)
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("failed", null), results)
        assertEquals("earpiece", saved.single())
        assertEquals(attempts + 1, room.writes.size)
    }

    @Test fun explicitChoiceWhileUnpluggedCancelsWiredRestore() = runTest {
        val room = Room(wired, speaker)
        val routes = AudioRoute(this, "wired", saved::add, events::add)
        routes.attach(room)
        room.update(speaker, speaker)
        routes.pick("speaker")
        room.update(speaker, wired, speaker)
        assertEquals(Kind.SPEAKER, room.writes.last())
        routes.pick("automatic")
        assertEquals("automatic", routes.state.pendingId)
        room.update(wired, speaker, wired)
        assertEquals(listOf("speaker", null), saved)
        assertEquals("automatic", routes.state.preferredId)
        assertEquals(listOf(Kind.WIRED, null, Kind.SPEAKER, null), room.writes)
    }

    @Test fun latestRequestWinsAndLateConfirmationCannotRewriteChoice() = runTest {
        val room = Room(speaker, receiver, wired)
        val routes = AudioRoute(this, null, saved::add, events::add)
        routes.attach(room)
        routes.pick("earpiece")
        routes.pick("wired")
        room.update(receiver, speaker, receiver, wired)
        assertTrue(saved.isEmpty())
        room.update(wired, speaker, receiver, wired)
        assertEquals(listOf("superseded", null), results)
        assertEquals(listOf("wired"), saved)
        assertNull(routes.state.pendingId)
    }

    @Test fun stalePageAndUnpluggedTargetCannotSelectReplacement() = runTest {
        val room = Room(speaker, buds)
        val routes = AudioRoute(this, null, saved::add, events::add)
        routes.attach(room)
        val old = routes.state
        val id = old.devices.single { it.kind == "bluetooth" }.id
        routes.pick("bluetooth")
        room.update(speaker, speaker)
        room.update(speaker, speaker, buds)
        routes.select(id, old.generation, old.revision) { results += it }
        routes.select(id, routes.state.generation, routes.state.revision) { results += it }
        routes.pick("bluetooth")
        routes.attach(Room(speaker))
        routes.select("automatic", old.generation, routes.state.revision) { results += it }
        assertEquals(listOf("unavailable", "stale", "unavailable", "superseded", "stale"), results)
        assertTrue(saved.isEmpty())
    }

    @Test fun timeoutRestoresPreviousChoiceAndLateReplyDoesNotSave() = runTest {
        val room = Room(speaker, receiver)
        val routes = AudioRoute(this, "speaker", saved::add, events::add)
        routes.attach(room)
        routes.pick("earpiece")
        testScheduler.advanceUntilIdle()
        room.update(receiver, speaker, receiver)
        assertEquals(listOf("failed"), results)
        assertEquals(Kind.SPEAKER, room.writes.last())
        assertNull(routes.state.pendingId)
        assertTrue(saved.isEmpty())
    }

    @Test fun refusedWriteAndLostCallbackBothSettle() = runTest {
        val room = Room(speaker, receiver)
        val routes = AudioRoute(this, null, saved::add, events::add)
        routes.attach(room)
        room.refuse = true
        routes.pick("earpiece")
        assertNull(routes.state.pendingId)
        room.refuse = false
        routes.pick("earpiece")
        room.reading = room.reading.copy(current = Kind.EARPIECE)
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("failed", null), results)
        assertEquals(listOf("earpiece"), saved)
    }

    @Test fun bluetoothWithSameLabelAndDifferentPhysicalOutputCannotConfirm() = runTest {
        val room = Room(speaker, buds)
        val routes = AudioRoute(this, "speaker", saved::add, events::add)
        routes.attach(room)
        routes.pick("bluetooth")
        room.update(buds.copy(key = "b".repeat(64)), speaker, buds)
        assertNull(routes.state.currentId)
        assertTrue(saved.isEmpty())
        assertTrue(results.isEmpty())
        room.update(buds, speaker, buds)
        assertEquals(buds.preference, saved.single())
        assertNull(results.single())
    }

    @Test fun failedRestoreDoesNotBlockCallAndCanRecover() = runTest {
        val room = Room(speaker, wired).apply { refuse = true }
        val routes = AudioRoute(this, "wired", saved::add, events::add)
        routes.attach(room)
        assertEquals("active", routes.state.status)
        room.refuse = false
        room.notify()
        assertEquals(listOf(Kind.WIRED), room.writes)
        assertTrue(saved.isEmpty())
    }

    @Test fun maskedAddressesAreNeverPersisted() {
        listOf("", "Buds", "00:00:00:00:00:00", "02:00:00:00:00:00", "FF:FF:FF:FF:FF:FF").forEach {
            assertNull(RoomAudioDevices.bluetoothKey(it))
        }
        val key = RoomAudioDevices.bluetoothKey("12:34:56:78:9a:bc")
        assertEquals(64, key?.length)
        assertEquals(key, RoomAudioDevices.bluetoothKey("12:34:56:78:9A:BC"))
    }
}
