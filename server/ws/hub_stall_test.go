package ws

import (
	"bytes"
	"context"
	"log"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
)

// A blocked log under Hub.mu was able to stall delivery to unrelated sockets.
// Test at the writer boundary so the regression fails without any timing assumptions.
type connectionLogCheck struct {
	h              *Hub
	t              *testing.T
	journal, admin int
}

func (w *connectionLogCheck) checkUnlocked() {
	w.t.Helper()
	if !w.h.mu.TryRLock() {
		w.t.Error("connection logging holds the hub write lock")
		return
	}
	w.h.mu.RUnlock()
}

func (w *connectionLogCheck) Write(data []byte) (int, error) {
	if bytes.Contains(data, []byte("stall-check")) {
		w.journal++
		w.checkUnlocked()
	}
	return len(data), nil
}

func (w *connectionLogCheck) Log(_ models.LogLevel, _ models.LogCategory, _, _ *string, _ string, _ map[string]string) {
	w.admin++
	w.checkUnlocked()
}

func TestHubConnectionLogsDoNotBlockBroadcasts(t *testing.T) {
	h := NewHub()
	check := &connectionLogCheck{h: h, t: t}
	h.SetAppLogger(check)
	old := log.Writer()
	log.SetOutput(check)
	defer log.SetOutput(old)
	for range 2 {
		c := &Client{userID: "stall-check", done: make(chan struct{})}
		if !h.addClient(c) {
			t.Fatal("could not register client")
		}
	}
	for c := range h.clients["stall-check"] {
		h.removeClient(c)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	h.RunConnectionLogs(ctx)
	if check.journal != 4 || check.admin != 1 {
		t.Fatalf("unexpected logs: journal=%d admin=%d", check.journal, check.admin)
	}
}

type pausedConnectionLogger struct {
	entered chan struct{}
	resume  chan struct{}
}

func (l pausedConnectionLogger) Log(_ models.LogLevel, _ models.LogCategory, user, _ *string, _ string, _ map[string]string) {
	if user != nil && *user == "first" {
		close(l.entered)
		<-l.resume
	}
}

func TestHubSlowLoggerDoesNotDelayOtherConnections(t *testing.T) {
	h := NewHub()
	h.connectionLogs = make(chan connectionLog, 1)
	logger := pausedConnectionLogger{make(chan struct{}), make(chan struct{})}
	h.SetAppLogger(logger)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); h.RunConnectionLogs(ctx) }()
	defer func() {
		cancel()
		close(logger.resume)
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Error("log worker did not stop")
		}
	}()
	// Put the sole writer inside the slow sink, then fill the buffer.
	h.queueConnectionLog(connectionLog{userID: "first"})
	select {
	case <-logger.entered:
	case <-time.After(3 * time.Second):
		t.Fatal("writer was not exercised")
	}
	h.queueConnectionLog(connectionLog{userID: "queued"})
	second := &Client{hub: h, userID: "second", done: make(chan struct{})}
	processed := make(chan struct{})
	go func() {
		defer close(processed)
		if h.addClient(second) {
			h.removeClient(second)
		}
	}()
	select {
	case <-processed:
	case <-time.After(3 * time.Second):
		t.Fatal("a blocked log stalled another connection")
	}
	select {
	case <-second.done:
	default:
		t.Fatal("second socket not closed")
	}
	m, warn := h.stalls.take().report(time.Now(), time.Now())
	if !warn || m["connection_logs_dropped"] != "2" {
		t.Fatalf("missing overflow evidence: %v", m)
	}
	h.mu.RLock()
	remaining := len(h.clients)
	h.mu.RUnlock()
	if remaining != 0 {
		t.Fatal("second client was not removed")
	}
}
