package services

import (
	"context"
	"testing"
	"time"
)

type recordingChangeLog struct{ before time.Time }

func (c *recordingChangeLog) PruneChanges(_ context.Context, before time.Time) (int64, error) {
	c.before = before
	return 0, nil
}

func TestPruneChangeLog_KeepsThirtyDays(t *testing.T) {
	changeLog := &recordingChangeLog{}
	started := time.Now()

	(&cleanupService{changeLog: changeLog}).pruneChangeLog(context.Background())

	if d := changeLog.before.Sub(started.Add(-30 * 24 * time.Hour)); d < 0 || d > time.Second {
		t.Fatalf("pruned before %v, want 30 days before %v", changeLog.before, started)
	}
}
