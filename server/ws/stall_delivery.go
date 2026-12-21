package ws

import (
	"hash/maphash"
	"strconv"
	"sync/atomic"
	"time"
)

// Only peers advertising the protocol receive tagged events. One outstanding
// sample per socket bounds work and prevents telemetry from delaying messages.
const (
	sampleInterval = 5 * time.Second
	sampleTimeout  = 30 * time.Second
	opTimingAck    = "timing_ack"
)

type deliveryProbe struct {
	platform string
	// Only WritePump advances the sequence and the sampling clock.
	sequence uint64
	next     time.Time
	pending  atomic.Pointer[deliverySample]
}
type deliverySample struct {
	id              uint64
	op              string
	queued, started time.Time
}

func deliveryPlatform(value string) string {
	switch value {
	case "windows", "macos", "linux", "android", "ios", "web":
		return value
	}
	return ""
}

func (c *Client) sampleFrame(f queuedFrame, now time.Time) []byte {
	p := &c.delivery
	if p.platform == "" || f.op == "" || now.Before(p.next) || len(f.data) == 0 || f.data[0] != '{' {
		return f.data
	}
	if p.sequence == 0 && f.op != OpReady {
		return f.data
	}
	var expired *deliverySample
	if prev := p.pending.Load(); prev != nil {
		if now.Sub(prev.started) < sampleTimeout {
			return f.data
		}
		if p.pending.CompareAndSwap(prev, nil) {
			expired = prev
		}
	}
	p.sequence++
	p.next = now.Add(sampleInterval)
	p.pending.Store(&deliverySample{p.sequence, f.op, f.at, now})
	stats := &c.hub.stalls
	stats.mu.Lock()
	t := stats.window.platform(p.platform)
	t.sent++
	if expired != nil {
		t.missing.record(c, expired, now)
	}
	stats.mu.Unlock()
	// Each broadcast shares one marshaled Event. Add the tag to a private copy.
	data := make([]byte, 0, len(f.data)+36)
	data = append(data, "{\"ws_sample\":"...)
	data = strconv.AppendUint(data, p.sequence, 10)
	data = append(data, ',')
	return append(data, f.data[1:]...)
}

func (c *Client) finishDelivery() {
	if pending := c.delivery.pending.Swap(nil); pending != nil {
		s := &c.hub.stalls
		s.mu.Lock()
		s.window.platform(c.delivery.platform).interrupted.record(c, pending, time.Now())
		s.mu.Unlock()
	}
}

// Without a reply we only know a lower bound on the wait. Keep these
// outcomes out of completed delivery percentiles and foreground stall rates.
type deliveryLoss struct {
	count   uint64
	users   map[uint64]struct{}
	maxWait time.Duration
	op      string
	started time.Time
}

func (l *deliveryLoss) record(c *Client, sample *deliverySample, now time.Time) {
	l.count++
	if c.userID != "" && len(l.users) < userLimit {
		if l.users == nil {
			l.users = make(map[uint64]struct{})
		}
		l.users[maphash.String(timingSeed, c.userID)] = struct{}{}
	}
	if wait := now.Sub(sample.started); l.count == 1 || wait > l.maxWait {
		l.maxWait = max(0, wait)
		l.op = sample.op
		l.started = sample.started
	}
}

func (l *deliveryLoss) report(fields map[string]string, name string) {
	fields[name] = strconv.FormatUint(l.count, 10)
	if l.count == 0 {
		return
	}
	fields[name+"_users"] = strconv.Itoa(len(l.users))
	fields[name+"_max_wait_ms"] = strconv.FormatInt(l.maxWait.Milliseconds(), 10)
	fields[name+"_peak_op"] = l.op
	fields[name+"_peak_start_utc"] = l.started.UTC().Format(time.RFC3339Nano)
}

type platformTimings struct {
	backgroundReconnect                                   latencySeries
	missing, interrupted                                  deliveryLoss
	sent, failed                                          uint64
	delivery, background, queue, handler, loop, reconnect latencySeries
	reasons                                               map[string]uint64
	peakQueue, peakHandler, peakLoop, peakOutbound        time.Duration
}

type platformWindows map[string]*platformTimings

func (w *stallWindow) platform(name string) *platformTimings {
	if w.platforms == nil {
		w.platforms = &platformWindows{}
	}
	p := (*w.platforms)[name]
	if p == nil {
		p = &platformTimings{reasons: make(map[string]uint64)}
		(*w.platforms)[name] = p
	}
	return p
}

func sampleDuration(data map[string]any, key string) (time.Duration, bool) {
	n, ok := data[key].(float64)
	if !ok || n < 0 || n > 86400000 {
		return 0, false
	}
	return time.Duration(n) * time.Millisecond, true
}

// No client clocks, close strings or payloads go to the log. Client-reported
// values are advisory and cannot change liveness, authorization or routing.
func (c *Client) observeDelivery(raw any) bool {
	p := &c.delivery
	pending := p.pending.Load()
	data, ok := raw.(map[string]any)
	if !ok || pending == nil || data["id"] != float64(pending.id) {
		return false
	}
	queue, qOK := sampleDuration(data, "queue_ms")
	handler, hOK := sampleDuration(data, "handler_ms")
	loop, lOK := sampleDuration(data, "loop_ms")
	background, bOK := data["background"].(bool)
	failed, fOK := data["failed"].(bool)
	if !qOK || !hOK || !lOK || !bOK || !fOK || !p.pending.CompareAndSwap(pending, nil) {
		return false
	}
	elapsed := time.Since(pending.queued)
	stats := &c.hub.stalls
	stats.mu.Lock()
	defer stats.mu.Unlock()
	t := stats.window.platform(p.platform)
	if failed {
		t.failed++
	}
	if pending.op == OpReady {
		reason, _ := data["reconnect"].(string)
		switch reason {
		case "heartbeat", "shutdown", "offline", "normal", "abnormal", "handshake", "other":
			if d, valid := sampleDuration(data, "reconnect_ms"); valid {
				if background {
					t.backgroundReconnect.observe(reason, d)
					t.reasons["background_"+reason]++
				} else {
					t.reconnect.observe(reason, d)
					t.reasons[reason]++
				}
			}
		}
	}
	if background {
		t.background.observe(pending.op, elapsed)
		return true
	}
	if elapsed > t.delivery.maximum {
		t.peakQueue, t.peakHandler, t.peakLoop, t.peakOutbound = queue, handler, loop, pending.started.Sub(pending.queued)
	}
	t.delivery.observe(pending.op, elapsed)
	t.queue.observe(pending.op, queue)
	t.handler.observe(pending.op, handler)
	t.loop.observe("event_loop", loop)
	stats.window.user(c, max(elapsed, queue, handler, loop) >= stallThreshold)
	return true
}

// Keep foreground and suspended samples separate. Peak fields describe
// the same delivery. Loop delay is a high-water mark since the previous ack.
func (w *stallWindow) reportPlatforms(fields map[string]string, series func(string, latencySeries), number func(string, uint64)) bool {
	if w.platforms == nil {
		return false
	}
	overdue := false
	for name, t := range *w.platforms {
		k := name + "_"
		number(k+"sent", t.sent)
		t.missing.report(fields, k+"missing")
		t.interrupted.report(fields, k+"interrupted")
		if t.missing.count > 0 || t.interrupted.maxWait >= sampleTimeout {
			overdue = true
		}
		number(k+"failed", t.failed)
		number(k+"background_count", t.background.count)
		number(k+"background_max_ms", uint64(t.background.maximum.Milliseconds()))
		for reason, count := range t.reasons {
			number(k+"reconnect_"+reason, count)
		}
		if t.backgroundReconnect.count > 0 {
			number(k+"background_reconnect_count", t.backgroundReconnect.count)
			number(k+"background_reconnect_max_ms", uint64(t.backgroundReconnect.maximum.Milliseconds()))
		}
		if t.reconnect.count > 0 {
			series(k+"reconnect", t.reconnect)
		}
		if t.delivery.count == 0 {
			continue
		}
		series(k+"delivery", t.delivery)
		series(k+"queue", t.queue)
		series(k+"handler", t.handler)
		series(k+"loop", t.loop)
		if t.delivery.stalled > 0 {
			number(k+"peak_queue_ms", uint64(t.peakQueue.Milliseconds()))
			number(k+"peak_handler_ms", uint64(t.peakHandler.Milliseconds()))
			number(k+"peak_loop_ms", uint64(t.peakLoop.Milliseconds()))
			number(k+"peak_out_queue_ms", uint64(t.peakOutbound.Milliseconds()))
		}
	}
	return overdue
}
