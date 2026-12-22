package ws

import (
	"hash/maphash"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	stallThreshold = 2 * time.Second
	reportInterval = 5 * time.Minute
)

var boundsMS = [...]int64{1, 5, 10, 25, 50, 100, 250, 500, 1000, 2000, 5000, 10000, 30000}

// Each stage has its own denominator. One blocked write can delay many
// queued frames. Adding the stage counts would overstate the incident rate.
type latencySeries struct {
	count, stalled uint64
	maximum        time.Duration
	bins           [len(boundsMS) + 1]uint64
	worstOp        string
	worstAt        time.Time
}

func (s *latencySeries) observe(op string, d time.Duration) {
	s.count++
	if d >= stallThreshold {
		s.stalled++
	}
	i := 0
	for i < len(boundsMS) && d > time.Duration(boundsMS[i])*time.Millisecond {
		i++
	}
	s.bins[i]++
	if d > s.maximum {
		s.maximum = d
		if d >= stallThreshold {
			s.worstOp = op
			s.worstAt = time.Now()
		}
	}
}

func (s *latencySeries) percentile(p uint64) int64 {
	target := (s.count*p + 99) / 100
	for i, n := range s.bins {
		if n >= target {
			upper := (s.maximum + time.Millisecond - 1).Milliseconds()
			if i < len(boundsMS) {
				return min(upper, boundsMS[i])
			}
			return upper
		}
		target -= n
	}
	return 0
}

// Discard salted hashes with the window. Only cardinalities leave memory.
var timingSeed = maphash.MakeSeed()

const userLimit = 4096

type audience struct{ observed, affected map[uint64]struct{} }

func (s *stallStats) user(c *Client, slow bool) {
	if c == nil || c.userID == "" {
		return
	}
	// Only the first observation per connection needs to hash and insert
	// the user. A later slow sample must still mark them as affected.
	windowID := s.completed + 1
	if c.observedWindow == windowID && !slow {
		return
	}
	c.observedWindow = windowID
	w := &s.window
	if w.users == nil {
		w.users = &audience{make(map[uint64]struct{}), make(map[uint64]struct{})}
	}
	id := maphash.String(timingSeed, c.userID)
	if len(w.users.observed) < userLimit {
		w.users.observed[id] = struct{}{}
	}
	if slow && len(w.users.affected) < userLimit {
		w.users.affected[id] = struct{}{}
	}
}

type stallWindow struct {
	logsDropped                                               uint64
	platforms                                                 *platformWindows
	inbound, handler, dispatch, outbound, write, rtt, hubWait latencySeries
	users                                                     *audience
	inFull, outFull, writeErrors, readTimeouts                uint64
	probes, pingErrors, missingPongs, interrupted             uint64
}

// Only bounded counters are shared. No logging, network I/O or hub lock
// acquisition while holding mu.
type stallStats struct {
	logsDropped atomic.Uint64 // overflow on the registration path must not wait on mu
	mu          sync.Mutex
	window      stallWindow
	completed   uint64
}

func (s *stallStats) handled(c *Client, op string, wait, run time.Duration) {
	s.mu.Lock()
	s.window.inbound.observe(op, wait)
	s.user(c, max(wait, run) >= stallThreshold)
	s.window.handler.observe(op, run)
	s.mu.Unlock()
}

// One sample per hub broadcast, from serialization through lock wait and
// fan-out. Per-socket queue timestamps cannot see a delay before enqueue.
func (s *stallStats) dispatched(start time.Time, op string, wait time.Duration) {
	elapsed := time.Since(start)
	s.mu.Lock()
	s.window.dispatch.observe(op, elapsed)
	s.window.hubWait.observe(op, wait)
	s.mu.Unlock()
}

func (s *stallStats) wrote(c *Client, op string, wait, run time.Duration, failed bool) {
	s.mu.Lock()
	s.window.outbound.observe(op, wait)
	s.user(c, max(wait, run) >= stallThreshold)
	s.window.write.observe(op, run)
	if failed {
		s.window.writeErrors++
	}
	s.mu.Unlock()
}

func (s *stallStats) take() stallWindow {
	s.mu.Lock()
	defer s.mu.Unlock()
	w := s.window
	w.logsDropped = s.logsDropped.Swap(0)
	s.window = stallWindow{}
	s.completed++
	return w
}

func (w stallWindow) report(start, end time.Time) (map[string]string, bool) {
	m := map[string]string{
		"schema":       "ws_timing_v1",
		"start_utc":    start.UTC().Format(time.RFC3339Nano),
		"end_utc":      end.UTC().Format(time.RFC3339Nano),
		"threshold_ms": strconv.FormatInt(stallThreshold.Milliseconds(), 10),
	}
	number := func(key string, n uint64) { m[key] = strconv.FormatUint(n, 10) }
	var bounds []string
	for _, b := range boundsMS {
		bounds = append(bounds, strconv.FormatInt(b, 10))
	}
	m["bins_ms"] = strings.Join(bounds, ",") + ",inf"
	if w.users != nil {
		number("observed_users", uint64(len(w.users.observed)))
		number("slow_socket_users", uint64(len(w.users.affected)))
		number("user_cap", userLimit)
	}
	slow := false
	series := func(name string, v latencySeries) {
		number(name+"_count", v.count)
		number(name+"_stalls", v.stalled)
		m[name+"_max_ms"] = strconv.FormatInt(v.maximum.Milliseconds(), 10)
		if v.count > 0 {
			var bins []string
			for _, n := range v.bins {
				bins = append(bins, strconv.FormatUint(n, 10))
			}
			m[name+"_hist"] = strings.Join(bins, ",")
			m[name+"_p95_upper_ms"] = strconv.FormatInt(v.percentile(95), 10)
			m[name+"_p99_upper_ms"] = strconv.FormatInt(v.percentile(99), 10)
		}
		if v.stalled > 0 {
			m[name+"_peak_op"] = v.worstOp
			m[name+"_peak_utc"] = v.worstAt.UTC().Format(time.RFC3339Nano)
			slow = true
		}
	}
	series("in_queue", w.inbound)
	series("handler", w.handler)
	series("dispatch", w.dispatch)
	series("hub_wait", w.hubWait)
	series("out_queue", w.outbound)
	series("write", w.write)
	series("rtt", w.rtt)
	overdue := w.reportPlatforms(m, series, number)
	if overdue {
		m["unconfirmed_timeout"] = "true"
	}
	number("connection_logs_dropped", w.logsDropped)
	number("in_full", w.inFull)
	number("out_full", w.outFull)
	number("write_errors", w.writeErrors)
	number("read_timeouts", w.readTimeouts)
	number("probes", w.probes)
	number("ping_errors", w.pingErrors)
	number("missing_pongs", w.missingPongs)
	number("interrupted_probes", w.interrupted)
	// Sleep, app suspension and ordinary disconnects can interrupt probes.
	// Report them separately without inferring a stall.
	return m, slow || overdue || w.logsDropped > 0 || w.inFull > 0 || w.outFull > 0
}

func (s *stallStats) queueFull(inbound bool) {
	s.mu.Lock()
	if inbound {
		s.window.inFull++
	} else {
		s.window.outFull++
	}
	s.mu.Unlock()
}
