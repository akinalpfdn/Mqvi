package services

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"

	"github.com/livekit/protocol/livekit"
)

// The participant writer's own rules, against a session and an SFU it is handed: it writes what the
// session says when it writes, writes again when that changed during the write, runs one identity at a
// time, and waits a few seconds for a participant not in the room yet.

type fakeDesires struct {
	mu         sync.Mutex
	muted      bool
	decided    bool
	basisReads int // database reads, the cost the writer keeps to one per pass
}

func (f *fakeDesires) set(muted bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.muted = muted
}

func (f *fakeDesires) participantBasis(context.Context, string, string, string) (participantBasis, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.basisReads++
	return participantBasis{speakRead: true, perms: models.PermAll}, f.decided
}

func (f *fakeDesires) desiredParticipant(_, _ string, basis participantBasis) (participantDesire, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return participantDesire{permission: channelPublishPermission(f.muted, basis.perms)}, true
}

func (f *fakeDesires) reads() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.basisReads
}

type fakeUpdater struct {
	mu       sync.Mutex
	written  []bool // muted, per write
	absent   int    // the next writes answer "not in the room"
	running  int
	maxRun   int
	duringFn func() // runs inside a write, before it lands
	delay    time.Duration
	fail     error // every write answers this
}

func (f *fakeUpdater) updateParticipant(_ context.Context, _, _, _ string, req *livekit.UpdateParticipantRequest) error {
	f.mu.Lock()
	if f.absent > 0 {
		f.absent--
		f.mu.Unlock()
		return errParticipantAbsent
	}
	if f.fail != nil {
		f.mu.Unlock()
		return f.fail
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
	f.written = append(f.written, !micAllowedBy(req.GetPermission()))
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
	w := newParticipantWriter(d, u, func(string, string, error) {}, stopped)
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

func TestParticipantWriter_ShouldKeepTryingForAParticipantNotInTheRoomYet(t *testing.T) {
	d := &fakeDesires{decided: true, muted: true}
	u := &fakeUpdater{absent: 2} // the websocket join landed before the LiveKit connect
	w := newTestWriter(t, d, u)

	w.Sync("srv", "ch", "user")
	w.waitIdle(t)

	if got := u.writes(); len(got) != 1 || !got[0] {
		t.Fatalf("writes %v, want the mute once the participant arrived", got)
	}
}

func TestParticipantWriter_ShouldGiveUpOnAParticipantThatNeverArrives(t *testing.T) {
	d := &fakeDesires{decided: true}
	u := &fakeUpdater{absent: 100}
	w := newTestWriter(t, d, u)

	w.Sync("srv", "ch", "user")
	w.waitIdle(t)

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
	w := newParticipantWriter(d, u, func(string, string, error) {}, stopped)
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

// A moderator's request, a role change's loop or a join must not wait seconds for a participant that is
// not in the room (review 2026-12-13): its join webhook and the sweep check the connection when it comes.
func TestParticipantWriter_ShouldReleaseSyncWaitAtOnceWhenTheParticipantIsNotInTheRoom(t *testing.T) {
	d := &fakeDesires{decided: true}
	u := &fakeUpdater{absent: 100}
	w := newTestWriter(t, d, u)
	w.absentRetry = []time.Duration{time.Hour}

	start := time.Now()
	w.SyncWait(context.Background(), "srv", "ch", "user")

	if waited := time.Since(start); waited > 500*time.Millisecond {
		t.Fatalf("SyncWait held its caller %v for an absent participant", waited)
	}
}

// A request arriving while the writer waits for the participant is taken over by that wait, which it
// wakes: the newest state is written as soon as the participant is there, not after the wait runs out.
func TestParticipantWriter_ShouldWriteTheNewestStateWhenARequestWakesAnArrivalWait(t *testing.T) {
	d := &fakeDesires{decided: true}
	u := &fakeUpdater{absent: 1}
	w := newTestWriter(t, d, u)
	w.absentRetry = []time.Duration{time.Hour}

	w.Sync("srv", "ch", "user")
	waitFor(t, "the arrival wait", func() bool {
		w.mu.Lock()
		defer w.mu.Unlock()
		job := w.jobs["user"]
		return job != nil && job.absent
	})
	d.set(true) // the moderator mutes while the participant is still connecting
	w.SyncWait(context.Background(), "srv", "ch", "user")
	w.waitIdle(t)

	if got := u.writes(); len(got) != 1 || !got[0] {
		t.Fatalf("writes %v, want the mute written once the wait was woken", got)
	}
}

// Passes talking to the SFU at once are bounded: after a restart every reconnect is a new join.
func TestParticipantWriter_ShouldBoundThePassesTalkingToTheSFUAtOnce(t *testing.T) {
	d := &fakeDesires{decided: true}
	u := &fakeUpdater{delay: 20 * time.Millisecond}
	w := newTestWriter(t, d, u)
	w.slots = make(chan struct{}, 4)

	refs := make([]participantRef, 0, 40)
	for i := 0; i < 40; i++ {
		refs = append(refs, participantRef{serverID: "srv", channelID: "ch", identity: fmt.Sprintf("user-%d", i)})
	}
	w.SyncAllWait(context.Background(), refs)

	u.mu.Lock()
	defer u.mu.Unlock()
	if u.maxRun > 4 {
		t.Fatalf("%d SFU writes ran at once, want at most 4", u.maxRun)
	}
	if len(u.written) != 40 {
		t.Fatalf("%d writes, want 40", len(u.written))
	}
}

// A role change resolves 3 permissions per participant otherwise (review 2026-12-13): the writer reads
// the database once per pass, and checks the write against the session only.
func TestParticipantWriter_ShouldReadTheDatabaseOncePerPass(t *testing.T) {
	d := &fakeDesires{decided: true, muted: true}
	u := &fakeUpdater{delay: 5 * time.Millisecond}
	u.duringFn = func() { d.set(false) } // the session changes while the write is on its way
	w := newTestWriter(t, d, u)

	w.SyncWait(context.Background(), "srv", "ch", "user")

	if got := u.writes(); len(got) != 2 {
		t.Fatalf("writes %v, want two (the change was written again)", got)
	}
	if n := d.reads(); n != 1 {
		t.Fatalf("%d database reads in one pass, want 1", n)
	}
}

func TestParticipantWriter_ShouldNotReadTheDatabaseWhenTheRequestBringsTheBasis(t *testing.T) {
	d := &fakeDesires{decided: true, muted: true}
	u := &fakeUpdater{}
	w := newTestWriter(t, d, u)

	w.SyncAllWait(context.Background(), []participantRef{{
		serverID: "srv", channelID: "ch", identity: "user", basis: &participantBasis{speakRead: true, perms: models.PermAll},
	}})

	if n := d.reads(); n != 0 {
		t.Fatalf("%d database reads for a request that brought its basis", n)
	}
	if got := u.writes(); len(got) != 1 || !got[0] {
		t.Fatalf("writes %v, want the mute", got)
	}
}

// A request taken over by a pass waiting for the participant may be a role change: the pass reads the
// basis again rather than writing the Speak it read before.
func TestParticipantWriter_ShouldReadTheBasisAgainForARequestTakenOverWhileWaiting(t *testing.T) {
	d := &fakeDesires{decided: true}
	u := &fakeUpdater{absent: 1}
	w := newTestWriter(t, d, u)
	w.absentRetry = []time.Duration{time.Hour}

	w.Sync("srv", "ch", "user")
	waitFor(t, "the arrival wait", func() bool {
		w.mu.Lock()
		defer w.mu.Unlock()
		job := w.jobs["user"]
		return job != nil && job.absent
	})
	w.Sync("srv", "ch", "user") // taken over, and wakes the wait
	w.waitIdle(t)

	if n := d.reads(); n != 2 {
		t.Fatalf("%d database reads, want 2 (the first, and one for the request taken over)", n)
	}
}

func TestParticipantWriter_SyncResultShouldTellHowTheWriteEnded(t *testing.T) {
	ref := participantRef{serverID: "srv", channelID: "ch", identity: "user"}
	tests := []struct {
		name    string
		decided bool
		absent  int
		want    error
	}{
		{"written", true, 0, nil},
		{"not in the room", true, 10, errParticipantAbsent},
		{"rights not readable", false, 0, errBasisUnavailable},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			w := newTestWriter(t, &fakeDesires{decided: tc.decided}, &fakeUpdater{absent: tc.absent})

			if got := w.SyncResult(context.Background(), ref); !errors.Is(got, tc.want) {
				t.Fatalf("outcome %v, want %v", got, tc.want)
			}
		})
	}
}

// A write the SFU keeps refusing is reported once, after its retries: shown muted while able to speak
// must reach the admin log (review 2026-12-13: only stdout had it after the move to one writer).
func TestParticipantWriter_ShouldReportAWriteTheSFUKeptRefusing(t *testing.T) {
	refused := errors.New("twirp error unavailable")
	w := newTestWriter(t, &fakeDesires{decided: true}, &fakeUpdater{fail: refused})
	var reports []error
	var mu sync.Mutex
	w.reportFailure = func(_, _ string, err error) {
		mu.Lock()
		defer mu.Unlock()
		reports = append(reports, err)
	}

	got := w.SyncResult(context.Background(), participantRef{serverID: "srv", channelID: "ch", identity: "user"})

	mu.Lock()
	defer mu.Unlock()
	if !errors.Is(got, refused) || len(reports) != 1 || !errors.Is(reports[0], refused) {
		t.Fatalf("outcome %v, reports %v: want the refusal, reported once", got, reports)
	}
}
