package services

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/livekit/protocol/livekit"
)

// The participant writer's own rules, against a session and an SFU it is handed: it writes what the
// session says when it writes, writes again when that changed during the write, runs one identity at a
// time, and waits a few seconds for a participant not in the room yet.

type fakeDesires struct {
	mu      sync.Mutex
	muted   bool
	decided bool
}

func (f *fakeDesires) set(muted bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.muted = muted
}

func (f *fakeDesires) desiredParticipant(context.Context, string, string) (participantDesire, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return participantDesire{permission: buildServerMutePermission(f.muted, true)}, f.decided
}

type fakeUpdater struct {
	mu       sync.Mutex
	written  []bool // muted, per write
	absent   int    // the next writes answer "not in the room"
	running  int
	maxRun   int
	duringFn func() // runs inside a write, before it lands
	delay    time.Duration
}

func (f *fakeUpdater) updateParticipant(_ context.Context, _, _ string, req *livekit.UpdateParticipantRequest) error {
	f.mu.Lock()
	if f.absent > 0 {
		f.absent--
		f.mu.Unlock()
		return errParticipantAbsent
	}
	f.running++
	f.maxRun = max(f.maxRun, f.running)
	during, delay := f.duringFn, f.delay
	f.duringFn = nil
	f.mu.Unlock()

	// A LiveKit call takes time (tens of ms in production).
	time.Sleep(delay)
	if during != nil {
		during()
	}

	f.mu.Lock()
	defer f.mu.Unlock()
	f.running--
	f.written = append(f.written, len(req.GetPermission().GetCanPublishSources()) > 0)
	return nil
}

func (f *fakeUpdater) writes() []bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]bool(nil), f.written...)
}

func newTestWriter(t *testing.T, d *fakeDesires, u *fakeUpdater) *participantWriter {
	t.Helper()
	stopped := make(chan struct{})
	t.Cleanup(func() { close(stopped) })
	w := newParticipantWriter(d, u, stopped)
	w.absentRetry = []time.Duration{5 * time.Millisecond, 5 * time.Millisecond}
	w.errorRetry = []time.Duration{time.Millisecond}
	w.logf = func(string, ...any) {}
	return w
}

func TestParticipantWriter_ShouldWriteTheDesireReadAtWriteTime(t *testing.T) {
	d := &fakeDesires{decided: true}
	u := &fakeUpdater{delay: 10 * time.Millisecond}
	w := newTestWriter(t, d, u)

	w.Sync("srv", "ch", "user") // asked while not muted...
	d.set(true)                 // ...muted before the write
	w.waitIdle(t)

	got := u.writes()
	if len(got) == 0 || !got[len(got)-1] {
		t.Fatalf("writes %v: the last write must carry the mute set before it", got)
	}
}

func TestParticipantWriter_ShouldWriteAgainWhenTheDesireChangedDuringTheWrite(t *testing.T) {
	d := &fakeDesires{decided: true, muted: true}
	u := &fakeUpdater{delay: 5 * time.Millisecond}
	u.duringFn = func() { d.set(false) } // a moderator's lift while the mute is on its way
	w := newTestWriter(t, d, u)

	w.SyncWait(context.Background(), "srv", "ch", "user")

	if got := u.writes(); len(got) != 2 || !got[0] || got[1] {
		t.Fatalf("writes %v, want [muted, lifted]", got)
	}
}

func TestParticipantWriter_ShouldRunOneIdentitysWritesOneAtATime(t *testing.T) {
	d := &fakeDesires{decided: true}
	u := &fakeUpdater{delay: 5 * time.Millisecond}
	w := newTestWriter(t, d, u)

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			d.set(i%2 == 0)
			w.SyncWait(context.Background(), "srv", "ch", "user")
		}(i)
	}
	wg.Wait()

	u.mu.Lock()
	defer u.mu.Unlock()
	if u.maxRun != 1 {
		t.Fatalf("%d writes of one identity ran at once", u.maxRun)
	}
}

func TestParticipantWriter_ShouldWaitForAParticipantNotInTheRoomYet(t *testing.T) {
	d := &fakeDesires{decided: true, muted: true}
	u := &fakeUpdater{absent: 2} // the websocket join landed before the LiveKit connect
	w := newTestWriter(t, d, u)

	w.SyncWait(context.Background(), "srv", "ch", "user")

	if got := u.writes(); len(got) != 1 || !got[0] {
		t.Fatalf("writes %v, want the mute once the participant arrived", got)
	}
}

func TestParticipantWriter_ShouldGiveUpOnAParticipantThatNeverArrives(t *testing.T) {
	d := &fakeDesires{decided: true}
	u := &fakeUpdater{absent: 100}
	w := newTestWriter(t, d, u)

	w.SyncWait(context.Background(), "srv", "ch", "user")

	u.mu.Lock()
	defer u.mu.Unlock()
	if tried := 100 - u.absent; tried != len(w.absentRetry)+1 {
		t.Fatalf("tried %d times, want %d", tried, len(w.absentRetry)+1)
	}
}

func TestParticipantWriter_ShouldWriteNothingWhenTheDesireCannotBeDecided(t *testing.T) {
	d := &fakeDesires{decided: false}
	u := &fakeUpdater{}
	w := newTestWriter(t, d, u)

	w.SyncWait(context.Background(), "srv", "ch", "user")

	if got := u.writes(); len(got) != 0 {
		t.Fatalf("writes %v for an undecided desire", got)
	}
}

func TestParticipantWriter_ShouldReturnFromSyncWaitOnlyAfterTheWrite(t *testing.T) {
	d := &fakeDesires{decided: true, muted: true}
	u := &fakeUpdater{delay: 20 * time.Millisecond}
	w := newTestWriter(t, d, u)

	w.SyncWait(context.Background(), "srv", "ch", "user")

	if got := u.writes(); len(got) != 1 {
		t.Fatalf("SyncWait returned with %d writes, want the write done", len(got))
	}
}

func TestParticipantWriter_ShouldStopRetryingWhenTheServiceStops(t *testing.T) {
	d := &fakeDesires{decided: true}
	u := &fakeUpdater{absent: 100}
	stopped := make(chan struct{})
	w := newParticipantWriter(d, u, stopped)
	w.absentRetry = []time.Duration{time.Hour}
	w.logf = func(string, ...any) {}

	w.Sync("srv", "ch", "user")
	time.Sleep(10 * time.Millisecond)
	close(stopped)

	deadline := time.Now().Add(time.Second)
	for {
		w.mu.Lock()
		idle := len(w.jobs) == 0
		w.mu.Unlock()
		if idle {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the writer kept retrying after the service stopped")
		}
		time.Sleep(time.Millisecond)
	}
}
