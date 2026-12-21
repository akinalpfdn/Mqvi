package ws

import (
	"bytes"
	"log"
	"testing"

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
	if check.journal != 4 || check.admin != 1 {
		t.Fatalf("unexpected logs: journal=%d admin=%d", check.journal, check.admin)
	}
}
