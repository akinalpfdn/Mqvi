package services

import (
	"testing"
	"time"
)

// waitIdle waits until the writer has nothing pending or running: setup joins' writes are done before a
// test counts what it writes itself.
func (w *participantWriter) waitIdle(t *testing.T) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		w.mu.Lock()
		idle := len(w.jobs) == 0
		w.mu.Unlock()
		if idle {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the participant writer never went idle")
		}
		time.Sleep(time.Millisecond)
	}
}
