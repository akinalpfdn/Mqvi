package ws

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/akinalp/mqvi/models"
)

type stallLogger struct {
	t       *testing.T
	reports []map[string]string
}

func (l *stallLogger) Insert(ctx context.Context, entry *models.AppLog) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if entry.Category != models.LogCategoryWS || entry.UserID != nil || entry.ServerID != nil || entry.Message != "WebSocket timings" {
		l.t.Error("unexpected timing report identity or category")
	}
	var fields map[string]string
	if err := json.Unmarshal([]byte(entry.Metadata), &fields); err != nil {
		return err
	}
	fields["level"] = string(entry.Level)
	l.reports = append(l.reports, fields)
	return nil
}

func TestStallWindow(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := NewHub()
		logger := &stallLogger{t: t}

		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		go h.RunStallReports(ctx, logger)
		synctest.Wait()
		h.stalls.wrote(nil, "", 0, stallThreshold-time.Nanosecond, false)
		time.Sleep(reportInterval + time.Second)
		synctest.Wait()
		if len(logger.reports) != 1 || logger.reports[0]["level"] != "info" || h.stalls.take() != (stallWindow{}) {
			t.Fatal("healthy window must rotate without an admin warning")
		}
		h.stalls.wrote(nil, "", stallThreshold, 0, false)
		h.stalls.wrote(nil, "", 0, 3*time.Second, true)
		h.stalls.handled(nil, "", 0, 5*time.Second)
		time.Sleep(reportInterval)
		synctest.Wait()
		if len(logger.reports) != 2 || logger.reports[1]["level"] != "warn" {
			t.Fatal("expected one warning for the whole slow window")
		}
		m := logger.reports[1]
		if m["write_count"] != "2" || m["write_stalls"] != "1" || m["out_queue_stalls"] != "1" || m["write_max_ms"] != "3000" || m["write_errors"] != "1" || m["handler_stalls"] != "1" {
			t.Fatalf("stage or window mixup: %v", m)
		}
		h.stalls.queueFull(false)
		cancel()
		synctest.Wait()
		if len(logger.reports) != 3 || logger.reports[2]["out_full"] != "1" || logger.reports[2]["write_count"] != "0" {
			t.Fatal("shutdown must flush the last partial window once")
		}
	})
}

func TestStallSlowHandlerAndQueuedFollower(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := NewHub()
		c := &Client{hub: h, events: make(chan queuedEvent, 2), done: make(chan struct{})}
		defer c.markClosed()
		first := true
		h.onVoiceActivity = func(_, _ string) {
			if first {
				first = false
				time.Sleep(3 * time.Second)
			}
		}
		c.handleEvent(Event{Op: OpVoiceActivity})
		c.handleEvent(Event{Op: OpVoiceActivity})
		go c.eventPump()
		time.Sleep(4 * time.Second)
		synctest.Wait()
		w := h.stalls.take()
		if w.handler.count != 2 || w.handler.stalled != 1 || w.inbound.stalled != 1 || w.inbound.maximum != 3*time.Second {
			t.Fatalf("lost queue delay or misattributed it to the handler: %+v", w)
		}
	})
}

func TestStallConcurrentWindows(t *testing.T) {
	var stats stallStats
	var wg sync.WaitGroup
	var total uint64
	for range 8 {
		wg.Go(func() {
			for range 1000 {
				stats.wrote(nil, "", stallThreshold, 0, false)
			}
		})
	}
	for range 100 {
		w := stats.take()
		if w.write.count != w.outbound.stalled {
			t.Fatal("sample split across windows")
		}
		total += w.write.count
	}
	wg.Wait()
	if total+stats.take().write.count != 8000 {
		t.Fatal("lost or duplicated samples")
	}
}

// Simulate time before the hub can enqueue a frame without relying on real
// scheduler delays. The delay belongs to one broadcast, not every recipient.
type slowBroadcastPayload struct{}

func (slowBroadcastPayload) MarshalJSON() ([]byte, error) {
	time.Sleep(stallThreshold)
	return []byte("{}"), nil
}

func TestStallBeforeEnqueue(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := NewHub()
		a := join(h, "a", nil, nil)
		b := join(h, "b", nil, nil)
		start := time.Now()
		h.BroadcastToUsers([]string{"a", "b"}, Event{Op: OpMessageCreate, Data: slowBroadcastPayload{}})
		for _, c := range []*Client{a, b} {
			if len(c.send) != 1 || time.Since((<-c.send).at) != 0 {
				t.Fatal("dispatch delay attributed to socket queue")
			}
		}
		fields, warn := h.stalls.take().report(start, time.Now())
		if !warn || fields["dispatch_count"] != "1" || fields["dispatch_stalls"] != "1" || fields["dispatch_max_ms"] != "2000" {
			t.Fatalf("lost or double-counted slow broadcast: %v", fields)
		}
	})
}

type blockedArchive struct {
	stallLogger
	blockedUntil time.Time
}

func (a *blockedArchive) Insert(ctx context.Context, entry *models.AppLog) error {
	if time.Now().Before(a.blockedUntil) {
		return errors.New("test storage unavailable")
	}
	return a.stallLogger.Insert(ctx, entry)
}
func TestStallArchiveRecoversQuietWindow(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		h := NewHub()
		a := &blockedArchive{stallLogger: stallLogger{t: t}, blockedUntil: time.Now().Add(reportInterval + time.Second)}
		go h.RunStallReports(ctx, a)
		synctest.Wait()
		time.Sleep(reportInterval + time.Minute + time.Second)
		synctest.Wait()
		cancel()
		synctest.Wait()
		if len(a.reports) != 1 || a.reports[0]["write_count"] != "0" || a.reports[0]["heap_bytes"] == "" || a.reports[0]["gc_count"] == "" {
			t.Fatalf("lost or duplicated quiet window: %v", a.reports)
		}
	})
}

func TestStallUsersAcrossDevicesAndWindows(t *testing.T) {
	var stats stallStats
	a, b := &Client{userID: "same"}, &Client{userID: "same"}
	for range 2 {
		for range 10 {
			stats.wrote(a, OpMessageCreate, 0, time.Millisecond, false)
		}
		stats.handled(b, OpVoiceJoin, 0, time.Millisecond)
		stats.wrote(a, OpMessageCreate, 0, stallThreshold, false)
		w := stats.take()
		if w.users == nil || len(w.users.observed) != 1 || len(w.users.affected) != 1 || w.write.count != 11 || w.handler.count != 1 {
			t.Fatalf("lost or duplicated users, late stalls or frame timings: %+v", w)
		}
	}
}
