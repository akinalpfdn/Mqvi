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
	outdated   int // the next desires cannot be told from the basis read: the session changed since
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
	if f.outdated > 0 {
		f.outdated--
		return participantDesire{}, false
	}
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
	fail     error            // every write answers this
	answers  map[string]error // room -> what its writes answer instead of landing
	rooms    []string         // the room of every write that landed
}

func (f *fakeUpdater) answer(channelID string, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.answers == nil {
		f.answers = map[string]error{}
	}
	f.answers[channelID] = err
}

func (f *fakeUpdater) roomsWritten() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.rooms...)
}

func (f *fakeUpdater) updateParticipant(_ context.Context, _, channelID, _ string, req *livekit.UpdateParticipantRequest) error {
	f.mu.Lock()
	if err := f.answers[channelID]; err != nil {
		f.mu.Unlock()
		return err
	}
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
	f.rooms = append(f.rooms, channelID)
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
		return w.waitsFor("user", "ch")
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
		return w.waitsFor("user", "ch")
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

// A room that cannot be written yet must not hold up the rooms that can: a user moved on from a channel they
// had just joined stayed audible in it for as long as the writer waited for them elsewhere (2026-12-23).
func TestParticipantWriter_ShouldWriteOtherRoomsWhileOneIsWaitedFor(t *testing.T) {
	for name, held := range map[string]error{"not in the room yet": errParticipantAbsent, "refused for now": errors.New("twirp error unavailable")} {
		t.Run(name, func(t *testing.T) {
			d := &fakeDesires{decided: true}
			u := &fakeUpdater{}
			u.answer("waited", held)
			w := newTestWriter(t, d, u)
			w.absentRetry, w.errorRetry = []time.Duration{time.Hour}, []time.Duration{time.Hour}
			w.Sync("srv", "waited", "user")
			waitFor(t, "the wait", func() bool { return w.waitsFor("user", "waited") })

			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			if err := w.SyncResult(ctx, participantRef{serverID: "srv", channelID: "other", identity: "user"}); err != nil {
				t.Fatalf("the other room was not written: %v", err)
			}
			if !w.waitsFor("user", "waited") {
				t.Fatal("writing the other room gave up the wait")
			}
		})
	}
}

func TestParticipantWriter_ShouldStillWriteTheWaitedRoomAfterOthers(t *testing.T) {
	d := &fakeDesires{decided: true}
	u := &fakeUpdater{}
	u.answer("waited", errParticipantAbsent)
	w := newTestWriter(t, d, u)
	w.absentRetry = []time.Duration{100 * time.Millisecond, 200 * time.Millisecond, 400 * time.Millisecond, 800 * time.Millisecond}
	w.Sync("srv", "waited", "user")
	waitFor(t, "the wait", func() bool { return w.waitsFor("user", "waited") })

	w.SyncWait(context.Background(), "srv", "other", "user")
	u.answer("waited", nil) // they connected
	w.waitIdle(t)

	if got := u.roomsWritten(); len(got) != 2 || got[0] != "other" || got[1] != "waited" {
		t.Fatalf("rooms written %v, want the other one, then the waited one", got)
	}
}

func TestParticipantWriter_ShouldRunOneIdentitysWritesOneAtATimeAcrossRooms(t *testing.T) {
	d := &fakeDesires{decided: true}
	u := &fakeUpdater{delay: 3 * time.Millisecond, absent: 4}
	w := newTestWriter(t, d, u)
	w.absentRetry = []time.Duration{time.Millisecond, 2 * time.Millisecond, 3 * time.Millisecond, 4 * time.Millisecond}

	for i := 0; i < 24; i++ {
		w.Sync("srv", fmt.Sprintf("ch-%d", i%4), "user")
		time.Sleep(time.Millisecond)
	}
	w.waitIdle(t)

	u.mu.Lock()
	defer u.mu.Unlock()
	if u.maxRun != 1 {
		t.Fatalf("%d writes of one identity ran at once", u.maxRun)
	}
}

// A newer request for a room whose write failed covers the failed one: both callers hear how it ended.
func TestParticipantWriter_ShouldReleaseTheCallerOfAFailedWriteWithTheNextOne(t *testing.T) {
	d := &fakeDesires{decided: true}
	u := &fakeUpdater{}
	u.answer("ch", errors.New("twirp error unavailable"))
	w := newTestWriter(t, d, u)
	w.errorRetry = []time.Duration{time.Hour}
	ref := participantRef{serverID: "srv", channelID: "ch", identity: "user"}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	first := make(chan error, 1)
	go func() { first <- w.SyncResult(ctx, ref) }()
	waitFor(t, "the wait", func() bool { return w.waitsFor("user", "ch") })

	u.answer("ch", nil)
	if err := w.SyncResult(ctx, ref); err != nil {
		t.Fatalf("the newer request: %v", err)
	}
	if err := <-first; err != nil {
		t.Fatalf("the older request: %v", err)
	}
}

func TestParticipantWriter_ShouldReadTheBasisAgainWhenTheSessionChangedSince(t *testing.T) {
	d := &fakeDesires{decided: true, muted: true, outdated: 1}
	u := &fakeUpdater{}
	w := newTestWriter(t, d, u)

	err := w.SyncResult(context.Background(), participantRef{serverID: "srv", channelID: "ch", identity: "user"})

	if got := u.writes(); err != nil || d.reads() != 2 || len(got) != 1 || !got[0] {
		t.Fatalf("outcome %v, %d reads, writes %v: want the mute written from a second read", err, d.reads(), got)
	}
}

// updaterFunc is an updater made of one function.
type updaterFunc func() error

func (f updaterFunc) updateParticipant(context.Context, string, string, string, *livekit.UpdateParticipantRequest) error {
	return f()
}

// A request made while an older write of the room is failing is not told that write's outcome.
func TestParticipantWriter_ShouldTellANewerRequestItsOwnOutcome(t *testing.T) {
	refused := errors.New("twirp error unavailable")
	arrived, release := make(chan struct{}), make(chan struct{})
	calls := 0 // one identity's writes never overlap
	w := newParticipantWriter(&fakeDesires{decided: true}, updaterFunc(func() error {
		if calls++; calls == 1 {
			close(arrived)
			<-release
			return refused
		}
		return nil
	}), func(string, string, error) {}, make(chan struct{}))
	w.errorRetry, w.logf = nil, func(string, ...any) {}
	ref := participantRef{serverID: "srv", channelID: "ch", identity: "user"}

	older, olderOutcome := w.request(ref)
	<-arrived
	newer, newerOutcome := w.request(ref)
	close(release)
	<-older
	<-newer

	if !errors.Is(*olderOutcome, refused) || *newerOutcome != nil {
		t.Fatalf("older %v, newer %v: want the refusal, then nil", *olderOutcome, *newerOutcome)
	}
}
