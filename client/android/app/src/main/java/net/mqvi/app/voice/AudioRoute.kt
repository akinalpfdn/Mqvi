package net.mqvi.app.voice

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** One call owner at a time. Only a confirmed user selection changes the saved preference. Main only. */
internal class AudioRoute(
    private val scope: CoroutineScope,
    stored: String?,
    private val save: (String?) -> Unit,
    private val changed: (State) -> Unit,
) {
    enum class Kind(val wire: String) {
        BLUETOOTH("bluetooth"), WIRED("wired"), SPEAKER("speaker"), EARPIECE("earpiece")
    }

    /** key is a local fingerprint, never a label or a bridge id. */
    data class Device(val kind: Kind, val name: String? = null, val key: String? = null) {
        val preference get() = if (kind == Kind.BLUETOOTH) key?.let { "bluetooth:$it" } else kind.wire
    }

    data class Reading(val devices: List<Device>, val current: Kind?, val currentBluetoothKey: String? = null)
    interface Port {
        fun start(refresh: () -> Unit)
        fun read(): Reading
        fun prefer(kind: Kind?, retry: Boolean)
        fun stop()
    }

    /** Reused across LiveKit rejoins, but never across different system calls. */
    interface CallPort : Port {
        var followSystem: Boolean
    }

    data class Option(val id: String, val kind: String, val name: String? = null)
    data class State(
        val generation: Int, val revision: Int, val status: String,
        val devices: List<Option>, val currentId: String?,
        val preferredKind: String, val preferredId: String?, val pendingId: String?,
    ) {
        // A preference or a pending switch is not a confirmed output.
        val usesEarpiece: Boolean
            get() = status == "active" && devices.any { it.id == currentId && it.kind == Kind.EARPIECE.wire }
    }

    private data class Request(val id: String, val complete: (String?) -> Unit)
    private var preferred = stored?.takeIf { value ->
        Kind.entries.any { it != Kind.BLUETOOTH && it.wire == value } ||
            value.matches(Regex("bluetooth:[a-f0-9]{64}"))
    }
    // A masked headset overrides the durable choice only for this room. After it
    // leaves, follow the system until the next explicit choice or room.
    private var roomOverride: String? = null
    private var port: Port? = null
    private var generation = 0
    private var nextId = 0
    private var devices = emptyMap<String, Device>()
    private var currentId: String? = null
    private var pending: Request? = null
    private var timeout: Job? = null
    private var requestedPriority: Kind? = null
    var state = snapshot(0)
        private set

    fun attach(next: Port) {
        detach()
        generation++
        port = next
        if (next is CallPort && next.followSystem) roomOverride = "automatic"
        next.start { if (port === next) refresh() }
        // Set the room priority before LiveKit starts audio, including on a lock-screen answer.
        val saved = Kind.entries.find { it.wire == preferred }
        if (saved != null && roomOverride == null) apply(saved)
        refresh()
    }

    fun detach() {
        val old = port ?: return
        port = null
        generation++
        old.stop()
        devices = emptyMap()
        roomOverride = null
        currentId = null
        requestedPriority = null
        finish("superseded")
    }

    private fun preferredId(): String? = when {
        roomOverride != null -> roomOverride
        preferred == null -> "automatic"
        else -> devices.entries.singleOrNull { it.value.preference == preferred }?.key
    }

    private fun snapshot(revision: Int): State {
        val status = when {
            port == null -> "idle"
            devices.isEmpty() -> "waiting"
            else -> "active"
        }
        val options = if (status == "active") listOf(Option("automatic", "automatic")) +
            devices.map { (id, d) -> Option(id, d.kind.wire, d.name) } else emptyList()
        val kind = roomOverride?.let { devices[it]?.kind?.wire ?: "automatic" }
            ?: preferred?.substringBefore(':') ?: "automatic"
        return State(generation, revision, status, options, currentId, kind, preferredId(), pending?.id)
    }

    private fun publish() {
        val next = snapshot(state.revision)
        if (next == state) return
        state = next.copy(revision = next.revision + 1)
        changed(state)
    }

    private fun apply(kind: Kind?, retry: Boolean = false): Boolean {
        if (!retry && kind == requestedPriority) return true
        return try {
            port?.prefer(kind, retry)
            requestedPriority = kind
            true
        } catch (_: RuntimeException) {
            // A failed restore must never abort the join or strand a pending bridge call.
            false
        }
    }

    fun refresh() {
        val reading = port?.read() ?: return
        // The SDK exposes at most one route per kind. Reordering cannot invalidate a live option.
        val before = devices.entries.associate { it.value to it.key }
        devices = reading.devices.sortedBy { it.kind.ordinal }.associateBy { before[it] ?: "d${++nextId}" }
        currentId = devices.entries.singleOrNull { (_, device) ->
            device.kind == reading.current && (device.key == null || device.key == reading.currentBluetoothKey)
        }?.key
        if (roomOverride != null && roomOverride !in devices) roomOverride = "automatic"

        val request = pending
        if (request == null) {
            if (devices.isNotEmpty()) apply(devices[preferredId()]?.kind)
            publish()
            return
        }
        val target = devices[request.id]
        if (target == null && request.id != "automatic") return finish("unavailable")
        // Automatic follows the SDK's first available route in its default ordering.
        val expected = if (target == null) devices.keys.firstOrNull() else request.id
        if (expected == null || currentId != expected) return publish()
        val choice = target?.preference
        if (target != null && choice == null) {
            roomOverride = request.id
            return finish(null)
        }
        try {
            save(choice)
        } catch (_: RuntimeException) {
            return finish("failed")
        }
        preferred = choice
        (port as? CallPort)?.followSystem = false
        roomOverride = null
        finish(null)
    }

    fun select(id: String, owner: Int, revision: Int, complete: (String?) -> Unit) {
        refresh()
        if (owner != generation || revision != state.revision) return complete("stale")
        if (state.status != "active" || state.devices.none { it.id == id }) return complete("unavailable")
        pending?.complete?.invoke("superseded")
        timeout?.cancel()
        val request = Request(id, complete)
        pending = request
        publish()
        // A posted priority is not confirmation. Only a deliberate tap can
        // force a retry, never a stream of device notifications.
        val target = devices[id]?.kind
        val expected = if (target == null) devices.keys.firstOrNull() else id
        if (!apply(target, retry = currentId != expected)) return finish("failed")
        // AudioSwitch posts to its own thread. No callback is required for an already active device.
        timeout = scope.launch {
            delay(4000)
            if (pending === request) refresh()
            if (pending === request) finish("failed")
        }
        refresh()
    }

    private fun finish(error: String?) {
        val request = pending
        pending = null
        timeout?.cancel()
        timeout = null
        if (error != null && port != null) apply(devices[preferredId()]?.kind)
        publish()
        request?.complete?.invoke(error)
    }
}
