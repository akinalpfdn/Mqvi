package ws

import (
	"runtime"
	"strconv"
	"time"
)

type resourceWindow struct {
	last, peakAt time.Time
	cpu          time.Duration
	available    bool
	peak         float64
	gc           uint32
	pauses       uint64
}

func newResourceWindow(now time.Time) resourceWindow {
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	cpu, ok := processCPU()
	return resourceWindow{last: now, cpu: cpu, available: ok, gc: m.NumGC, pauses: m.PauseTotalNs}
}

func (r *resourceWindow) sample(now time.Time) {
	if now.Sub(r.last) < time.Second {
		return
	}
	cpu, ok := processCPU()
	if ok && r.available {
		pct := 100 * float64(cpu-r.cpu) / float64(now.Sub(r.last))
		if pct >= r.peak {
			r.peak = pct
			r.peakAt = now
		}
	}
	r.last, r.cpu, r.available = now, cpu, ok
}

func (r *resourceWindow) report(fields map[string]string, end time.Time) {
	r.sample(end)
	if !r.peakAt.IsZero() {
		fields["cpu_peak_pct_one_core"] = strconv.FormatFloat(r.peak, 'f', 1, 64)
		fields["cpu_peak_end_utc"] = r.peakAt.UTC().Format(time.RFC3339Nano)
	}
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	fields["heap_bytes"] = strconv.FormatUint(m.HeapAlloc, 10)
	fields["goroutines"] = strconv.Itoa(runtime.NumGoroutine())
	fields["gc_count"] = strconv.FormatUint(uint64(m.NumGC-r.gc), 10)
	fields["gc_pause_us"] = strconv.FormatUint((m.PauseTotalNs-r.pauses)/1000, 10)
	r.gc, r.pauses, r.peak, r.peakAt = m.NumGC, m.PauseTotalNs, 0, time.Time{}
}
