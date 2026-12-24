package services

import (
	"context"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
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

// waitsFor reports whether identity's write in channelID waits for its next try.
func (w *participantWriter) waitsFor(identity, channelID string) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	job := w.jobs[identity]
	if job == nil {
		return false
	}
	for key := range job.waiting {
		if key.channelID == channelID {
			return true
		}
	}
	return false
}

// applyVoiceModeration sets the flags on the session and publishes them: SyncVoiceModeration without
// the store read, for tests that have no store.
func (s *voiceService) applyVoiceModeration(ctx context.Context, serverID, userID string, m models.VoiceModeration) {
	if channelID, changed := s.setVoiceModeration(serverID, userID, m); changed {
		s.publishVoiceModeration(ctx, serverID, channelID, userID)
	}
}
