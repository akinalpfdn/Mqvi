package net.mqvi.app.voice.dsp

/**
 * Runs an engine that takes [hop]-sample blocks on frames of another size, in place: samples are
 * queued until a whole hop is there, and the output lags by one hop, primed with silence, so every
 * frame always gets a full frame back. GTCRN at 48 kHz: 768-sample hops (16 ms) on WebRTC's
 * 480-sample frames (10 ms), adding 16 ms of delay — as the desktop app's worklet does.
 */
class HopAdapter(
    private val hop: Int,
    private val run: (input: FloatArray, output: FloatArray) -> Unit,
) {
    private val pending = FloatArray(hop * 2)
    private var pendingCount = 0
    private val ready = FloatArray(hop * 3)
    private var readyCount = hop
    private val hopIn = FloatArray(hop)
    private val hopOut = FloatArray(hop)

    fun process(frame: FloatArray, count: Int) {
        var offset = 0
        while (offset < count) {
            val take = minOf(count - offset, hop - pendingCount)
            System.arraycopy(frame, offset, pending, pendingCount, take)
            pendingCount += take
            offset += take
            if (pendingCount == hop) {
                System.arraycopy(pending, 0, hopIn, 0, hop)
                run(hopIn, hopOut)
                System.arraycopy(hopOut, 0, ready, readyCount, hop)
                readyCount += hop
                pendingCount = 0
            }
        }
        System.arraycopy(ready, 0, frame, 0, count)
        System.arraycopy(ready, count, ready, 0, readyCount - count)
        readyCount -= count
    }
}
