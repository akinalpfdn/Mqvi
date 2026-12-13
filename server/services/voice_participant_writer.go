package services

import (
	"context"
	"errors"
	"log"
	"maps"
	"sync"
	"time"

	"github.com/livekit/protocol/livekit"
	"google.golang.org/protobuf/proto"
)

// participantWriter is the one writer of what a participant holds in a room: its permission and the
// server-deafen attribute. Every path that changes them (a moderator's mute or deafen, a role or Speak
// change, a join, the courier giving the speaking right back, the reconciliation sweep) asks it to sync,
// and it writes what the session says at the moment of writing.
//
// Several writers each reading the session at their own moment let an older read land after a newer
// write (review 2026-12-13: a sweep's repair overwrote a moderator's lift), and a join wrote nothing at
// all. Here writes for one identity run one at a time, each pass reads the desired state just before
// writing and again after, and writes again while it changed.
//
// A participant not in the room yet (a websocket join ahead of its LiveKit connect, an iOS app suspended)
// is tried again for a few seconds in the background; whoever waits is released at once, since the token
// it connects with and the sweep cover it too. A request arriving meanwhile wakes that wait.
type participantWriter struct {
	desires participantDesires
	sfu     participantUpdater
	stopped <-chan struct{}
	logf    func(format string, args ...any)

	// absentRetry spaces the tries for a participant not in the room yet.
	absentRetry []time.Duration
	// errorRetry spaces the tries after a transient SFU error.
	errorRetry []time.Duration
	// slots bounds the passes talking to the SFU at once: after a restart every reconnect is a new join.
	slots chan struct{}

	mu   sync.Mutex
	jobs map[string]*writerJob // identity -> its queue
}

// participantDesires answers what identity should hold in channelID's room, in two parts: a basis read
// from the database once per write (the member's Speak and the like), and the desire computed from it and
// the session, cheap enough to read again after every write.
type participantDesires interface {
	// participantBasis is false when a read failed: nothing is written.
	participantBasis(ctx context.Context, channelID, identity string) (participantBasis, bool)
	// desiredParticipant is false when the session changed in a way basis did not read for.
	desiredParticipant(channelID, identity string, basis participantBasis) (participantDesire, bool)
}

// participantUpdater sends one participant update to the channel's room. errParticipantAbsent: not in
// the room (or no room yet).
type participantUpdater interface {
	updateParticipant(ctx context.Context, serverID, channelID string, req *livekit.UpdateParticipantRequest) error
}

var errParticipantAbsent = errors.New("participant not in the room")

// participantDesire is what a participant should hold. attributes nil leaves them as they are.
type participantDesire struct {
	permission *livekit.ParticipantPermission
	attributes map[string]string
}

func (d participantDesire) equal(o participantDesire) bool {
	return proto.Equal(d.permission, o.permission) && maps.Equal(d.attributes, o.attributes)
}

type writerKey struct{ serverID, channelID string }

// participantRef names a participant in a channel's room. basis, when set, is one the caller has just
// read (a role change resolves the permission anyway); otherwise the writer reads it.
type participantRef struct {
	serverID, channelID, identity string
	basis                         *participantBasis
}

// writerJob is one identity's queue. Guarded by participantWriter.mu.
type writerJob struct {
	running bool
	seq     uint64                          // numbers requests
	pending map[writerKey]uint64            // room -> the latest request not yet taken by a pass
	bases   map[writerKey]*participantBasis // room -> the basis that request brought, if any
	waiters map[writerKey][]writerWaiter

	// The pass in progress.
	passKey writerKey
	passSeq uint64        // the latest request it covers
	absent  bool          // waiting for the participant to arrive: a request for passKey is taken over
	wake    chan struct{} // ends that wait early (buffered 1)
	// A request taken over while waiting: the pass uses its basis, or reads one anew (a role change may
	// be what it is about), on its next try.
	rebase      bool
	rebaseBasis *participantBasis
}

type writerWaiter struct {
	seq uint64
	ch  chan struct{}
}

var (
	defaultAbsentRetry = []time.Duration{250 * time.Millisecond, 500 * time.Millisecond, time.Second, 2 * time.Second}
	defaultErrorRetry  = []time.Duration{250 * time.Millisecond, 250 * time.Millisecond}
)

const (
	// maxDesireChanges bounds the writes of one pass while the desired state keeps changing under it.
	maxDesireChanges = 3
	// maxBasisReads bounds the database reads of one pass: the first, one after the session changed
	// shape, one after a request taken over while waiting.
	maxBasisReads = 3
	// writerSlots bounds the passes talking to the SFU at once (LiveKit calls and the permission reads).
	writerSlots = 32
)

func newParticipantWriter(desires participantDesires, sfu participantUpdater, stopped <-chan struct{}) *participantWriter {
	return &participantWriter{
		desires:     desires,
		sfu:         sfu,
		stopped:     stopped,
		logf:        log.Printf,
		absentRetry: defaultAbsentRetry,
		errorRetry:  defaultErrorRetry,
		slots:       make(chan struct{}, writerSlots),
		jobs:        map[string]*writerJob{},
	}
}

// Sync asks for identity's participant in channelID's room to be written. It returns at once.
func (w *participantWriter) Sync(serverID, channelID, identity string) {
	w.request(participantRef{serverID: serverID, channelID: channelID, identity: identity})
}

// SyncWait is Sync, returning once the write is done, or found the participant not in the room (the
// background pass keeps trying), or ctx ends.
func (w *participantWriter) SyncWait(ctx context.Context, serverID, channelID, identity string) {
	w.wait(ctx, w.request(participantRef{serverID: serverID, channelID: channelID, identity: identity}))
}

// SyncAllWait asks for every ref at once and returns when each is released as SyncWait is.
func (w *participantWriter) SyncAllWait(ctx context.Context, refs []participantRef) {
	dones := make([]<-chan struct{}, 0, len(refs))
	for _, r := range refs {
		dones = append(dones, w.request(r))
	}
	for _, done := range dones {
		if !w.wait(ctx, done) {
			return
		}
	}
}

func (w *participantWriter) wait(ctx context.Context, done <-chan struct{}) bool {
	select {
	case <-done:
		return true
	case <-ctx.Done():
	case <-w.stopped:
	}
	return false
}

func (w *participantWriter) request(r participantRef) <-chan struct{} {
	key := writerKey{r.serverID, r.channelID}
	ch := make(chan struct{})
	w.mu.Lock()
	defer w.mu.Unlock()
	job := w.jobs[r.identity]
	if job == nil {
		job = &writerJob{
			pending: map[writerKey]uint64{}, bases: map[writerKey]*participantBasis{},
			waiters: map[writerKey][]writerWaiter{}, wake: make(chan struct{}, 1),
		}
		w.jobs[r.identity] = job
	}
	job.seq++
	if job.running && job.absent && job.passKey == key {
		// The pass waiting for this participant takes the request over: it reads the desired state
		// afresh on its next try, which this wakes. The participant is not there, so nobody waits.
		job.passSeq = job.seq
		job.rebase, job.rebaseBasis = true, r.basis
		close(ch)
		select {
		case job.wake <- struct{}{}:
		default:
		}
		return ch
	}
	job.pending[key] = job.seq
	job.bases[key] = r.basis
	job.waiters[key] = append(job.waiters[key], writerWaiter{seq: job.seq, ch: ch})
	if !job.running {
		job.running = true
		go w.run(r.identity, job)
	}
	return ch
}

// run drains one identity's queue, one room at a time; it ends when nothing is pending.
func (w *participantWriter) run(identity string, job *writerJob) {
	for {
		w.mu.Lock()
		var key writerKey
		var seq uint64
		found := false
		for k, s := range job.pending {
			key, seq, found = k, s, true
			break
		}
		if !found {
			job.running = false
			delete(w.jobs, identity)
			w.mu.Unlock()
			return
		}
		basis := job.bases[key]
		delete(job.pending, key)
		delete(job.bases, key)
		job.passKey, job.passSeq = key, seq
		job.rebase, job.rebaseBasis = false, nil
		w.mu.Unlock()

		w.pass(identity, key, job, basis)

		w.mu.Lock()
		w.releaseLocked(job, key)
		job.passKey = writerKey{}
		w.mu.Unlock()
	}
}

// releaseLocked lets go of the waiters the pass in progress covers. Caller holds w.mu.
func (w *participantWriter) releaseLocked(job *writerJob, key writerKey) {
	var still []writerWaiter
	for _, waiter := range job.waiters[key] {
		if waiter.seq <= job.passSeq {
			close(waiter.ch)
		} else {
			still = append(still, waiter)
		}
	}
	if len(still) == 0 {
		delete(job.waiters, key)
	} else {
		job.waiters[key] = still
	}
}

// pass writes what identity should hold in the room, computed just before each write, until a read
// after the write finds nothing new to write. The database is read for the basis once (or not at all
// when the request brought one), again only when the session changed shape or a request was taken over.
func (w *participantWriter) pass(identity string, key writerKey, job *writerJob, provided *participantBasis) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	var basis participantBasis
	reads := 0
	readBasis := func() bool {
		if reads >= maxBasisReads || !w.acquire() {
			return false
		}
		b, ok := w.desires.participantBasis(ctx, key.channelID, identity)
		w.releaseSlot()
		reads++
		basis = b
		return ok
	}
	if provided != nil {
		basis = *provided
	} else if !readBasis() {
		return
	}

	var written *participantDesire
	absentTries, errorTries := 0, 0
	for changes := 0; changes < maxDesireChanges; {
		desire, ok := w.desires.desiredParticipant(key.channelID, identity, basis)
		if !ok {
			if !readBasis() {
				return
			}
			continue
		}
		if written != nil && written.equal(desire) {
			return
		}
		if !w.acquire() {
			return
		}
		err := w.sfu.updateParticipant(ctx, key.serverID, key.channelID, &livekit.UpdateParticipantRequest{
			Identity: identity, Permission: desire.permission, Attributes: desire.attributes,
		})
		w.releaseSlot()
		switch {
		case err == nil:
			written = &desire
			changes++
		case errors.Is(err, errParticipantAbsent):
			if absentTries >= len(w.absentRetry) || !w.waitForArrival(job, key, w.absentRetry[absentTries]) {
				return // not there: the token it connects with, or the next sweep, carries the state
			}
			absentTries++
			w.mu.Lock()
			rebase, given := job.rebase, job.rebaseBasis
			job.rebase, job.rebaseBasis = false, nil
			w.mu.Unlock()
			if rebase {
				if given != nil {
					basis = *given
				} else if !readBasis() {
					return
				}
			}
		default:
			if errorTries >= len(w.errorRetry) || !w.sleep(w.errorRetry[errorTries], nil) {
				w.logf("[voice] participant write failed identity=%s channel=%s: %v", identity, key.channelID, err)
				return
			}
			errorTries++
		}
	}
}

// waitForArrival releases the waiters of the pass (the participant is not there), then waits d or until
// a new request for the room wakes it. False when the service stopped.
func (w *participantWriter) waitForArrival(job *writerJob, key writerKey, d time.Duration) bool {
	w.mu.Lock()
	w.releaseLocked(job, key)
	job.absent = true
	select { // a wake left from an earlier wait is not a new request
	case <-job.wake:
	default:
	}
	w.mu.Unlock()
	ok := w.sleep(d, job.wake)
	w.mu.Lock()
	job.absent = false
	w.mu.Unlock()
	return ok
}

func (w *participantWriter) acquire() bool {
	select {
	case w.slots <- struct{}{}:
		return true
	case <-w.stopped:
		return false
	}
}

func (w *participantWriter) releaseSlot() { <-w.slots }

// sleep waits d, or until wake fires; false when the service stopped first.
func (w *participantWriter) sleep(d time.Duration, wake <-chan struct{}) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return true
	case <-wake:
		return true
	case <-w.stopped:
		return false
	}
}
