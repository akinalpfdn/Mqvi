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
// change, a join, a LiveKit join webhook, the reconciliation sweep, the move courier silencing the rooms
// a moved user left and giving the speaking right back) asks it to sync, and it writes what the session
// says at the moment of writing.
//
// Several writers each reading the session at their own moment let an older read land after a newer
// write (review 2026-12-13: a sweep's repair overwrote a moderator's lift), and a join wrote nothing at
// all. Here writes for one identity run one at a time, each pass reads the desired state just before
// writing and again after, and writes again while it changed.
//
// A participant not in the room yet (a websocket join ahead of its LiveKit connect, an iOS app suspended)
// is tried again for a few seconds in the background; whoever waits is released at once, since its join
// webhook and the sweep check the connection when it comes. A room waiting for its next try holds up no
// other room of the identity, and a new request for it is tried at once.
type participantWriter struct {
	desires participantDesires
	sfu     participantUpdater
	stopped <-chan struct{}
	logf    func(format string, args ...any)
	// reportFailure records a write the SFU kept refusing (the admin log): the session says one thing
	// and the participant holds another until the next sweep.
	reportFailure func(identity, channelID string, err error)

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
	participantBasis(ctx context.Context, serverID, channelID, identity string) (participantBasis, bool)
	// desiredParticipant is false when the session changed in a way basis did not read for.
	desiredParticipant(channelID, identity string, basis participantBasis) (participantDesire, bool)
}

// participantUpdater sends one participant update to the channel's room, on instanceID ("" the channel's
// current one). errParticipantAbsent: not in the room (or no room yet).
type participantUpdater interface {
	updateParticipant(ctx context.Context, serverID, channelID, instanceID string, req *livekit.UpdateParticipantRequest) error
}

var (
	errParticipantAbsent = errors.New("participant not in the room")
	errBasisUnavailable  = errors.New("participant's rights could not be read")
	errWriterStopped     = errors.New("participant writer stopped")
)

// participantDesire is what a participant should hold. attributes nil leaves them as they are.
type participantDesire struct {
	permission *livekit.ParticipantPermission
	attributes map[string]string
}

func (d participantDesire) equal(o participantDesire) bool {
	return proto.Equal(d.permission, o.permission) && maps.Equal(d.attributes, o.attributes)
}

type writerKey struct{ serverID, channelID, instanceID string }

// participantRef names a participant in a channel's room: the channel's current one, or the one on
// instanceID (a move courier's room, which the channel may have left). basis, when set, is one the caller
// has just read (a role change resolves the permission anyway); otherwise the writer reads it.
type participantRef struct {
	serverID, channelID, identity string
	instanceID                    string
	basis                         *participantBasis
}

func (r participantRef) key() writerKey { return writerKey{r.serverID, r.channelID, r.instanceID} }

// writerJob is one identity's queue; it exists while run drains it. Guarded by participantWriter.mu.
type writerJob struct {
	seq     uint64                          // numbers requests
	pending map[writerKey]uint64            // room -> the latest request not yet taken by a pass
	bases   map[writerKey]*participantBasis // room -> the basis that request brought, if any
	waiters map[writerKey][]writerWaiter
	waiting map[writerKey]*writerPass // room -> its pass between two tries
	wake    chan struct{}             // a request came: ends the queue's sleep (buffered 1)
}

// writerPass is the writing of one room, over as many tries as it takes. Only run touches it.
type writerPass struct {
	key         writerKey
	seq         uint64            // the latest request it covers
	basis       *participantBasis // nil: read before the next write
	reads       int
	absentTries int
	errorTries  int
	absent      bool // waits for the participant to arrive, not for a transient error to pass
	due         time.Time
}

type writerWaiter struct {
	seq uint64
	ch  chan struct{}
	// Set before ch closes: nil once written (or nothing was left to write), else why not.
	outcome *error
}

var (
	defaultAbsentRetry = []time.Duration{250 * time.Millisecond, 500 * time.Millisecond, time.Second, 2 * time.Second}
	defaultErrorRetry  = []time.Duration{250 * time.Millisecond, 250 * time.Millisecond}
)

const (
	// maxDesireChanges bounds the writes of one pass while the desired state keeps changing under it.
	maxDesireChanges = 3
	// maxBasisReads bounds the database reads of one pass: the first, and one each time the session
	// changed in a way the basis did not read for.
	maxBasisReads = 3
	// writerSlots bounds the passes talking to the SFU at once (LiveKit calls and the permission reads).
	writerSlots = 32
)

func newParticipantWriter(desires participantDesires, sfu participantUpdater, reportFailure func(identity, channelID string, err error), stopped <-chan struct{}) *participantWriter {
	return &participantWriter{
		desires:       desires,
		sfu:           sfu,
		stopped:       stopped,
		logf:          log.Printf,
		reportFailure: reportFailure,
		absentRetry:   defaultAbsentRetry,
		errorRetry:    defaultErrorRetry,
		slots:         make(chan struct{}, writerSlots),
		jobs:          map[string]*writerJob{},
	}
}

// Sync asks for identity's participant in channelID's room to be written. It returns at once.
func (w *participantWriter) Sync(serverID, channelID, identity string) {
	w.request(participantRef{serverID: serverID, channelID: channelID, identity: identity})
}

// SyncWait is Sync, returning once the write is done, or found the participant not in the room (the
// background pass keeps trying), or ctx ends.
func (w *participantWriter) SyncWait(ctx context.Context, serverID, channelID, identity string) {
	done, _ := w.request(participantRef{serverID: serverID, channelID: channelID, identity: identity})
	w.wait(ctx, done)
}

// SyncAllWait asks for every ref at once and returns when each is released as SyncWait is.
func (w *participantWriter) SyncAllWait(ctx context.Context, refs []participantRef) {
	dones := make([]<-chan struct{}, 0, len(refs))
	for _, r := range refs {
		done, _ := w.request(r)
		dones = append(dones, done)
	}
	for _, done := range dones {
		if !w.wait(ctx, done) {
			return
		}
	}
}

// SyncResult is SyncWait for one ref, telling how it ended: nil once written, errParticipantAbsent when
// the participant is not in the room, or why nothing was written.
func (w *participantWriter) SyncResult(ctx context.Context, ref participantRef) error {
	done, outcome := w.request(ref)
	if !w.wait(ctx, done) {
		if err := ctx.Err(); err != nil {
			return err
		}
		return errWriterStopped
	}
	return *outcome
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

func (w *participantWriter) request(r participantRef) (<-chan struct{}, *error) {
	key := r.key()
	ch := make(chan struct{})
	outcome := new(error)
	w.mu.Lock()
	defer w.mu.Unlock()
	job, running := w.jobs[r.identity]
	if !running {
		job = &writerJob{
			pending: map[writerKey]uint64{}, bases: map[writerKey]*participantBasis{},
			waiters: map[writerKey][]writerWaiter{}, waiting: map[writerKey]*writerPass{}, wake: make(chan struct{}, 1),
		}
		w.jobs[r.identity] = job
	}
	job.seq++
	job.pending[key] = job.seq
	job.bases[key] = r.basis
	job.waiters[key] = append(job.waiters[key], writerWaiter{seq: job.seq, ch: ch, outcome: outcome})
	if !running {
		go w.run(r.identity, job)
		return ch, outcome
	}
	select {
	case job.wake <- struct{}{}:
	default:
	}
	return ch, outcome
}

// run drains one identity's queue, one write at a time; it ends when no room is pending or waiting.
func (w *participantWriter) run(identity string, job *writerJob) {
	for {
		w.mu.Lock()
		p, wait := job.nextLocked(time.Now())
		if p == nil && wait == 0 {
			delete(w.jobs, identity)
			w.mu.Unlock()
			return
		}
		w.mu.Unlock()

		if p == nil {
			if !w.sleep(wait, job.wake) {
				w.mu.Lock()
				delete(w.jobs, identity) // whoever waits sees the stop themselves
				w.mu.Unlock()
				return
			}
			continue
		}

		retry, outcome := w.try(identity, p)

		w.mu.Lock()
		if retry > 0 {
			p.due = time.Now().Add(retry)
			job.waiting[p.key] = p
		}
		if retry == 0 || p.absent {
			job.releaseLocked(p, outcome)
		}
		w.mu.Unlock()
	}
}

// nextLocked takes the next room to write: one just asked for, whose request replaces its waiting pass,
// or one whose wait is over. With none, how long until there is; zero when nothing is left. Caller holds w.mu.
func (j *writerJob) nextLocked(now time.Time) (*writerPass, time.Duration) {
	for key, seq := range j.pending {
		p := &writerPass{key: key, seq: seq, basis: j.bases[key]}
		delete(j.pending, key)
		delete(j.bases, key)
		delete(j.waiting, key)
		return p, 0
	}
	var first *writerPass
	for _, p := range j.waiting {
		if first == nil || p.due.Before(first.due) {
			first = p
		}
	}
	if first == nil {
		return nil, 0
	}
	if wait := first.due.Sub(now); wait > 0 {
		return nil, wait
	}
	delete(j.waiting, first.key)
	return first, 0
}

// releaseLocked lets go of the waiters p covers, with how it ended. Caller holds w.mu.
func (j *writerJob) releaseLocked(p *writerPass, outcome error) {
	var still []writerWaiter
	for _, waiter := range j.waiters[p.key] {
		if waiter.seq <= p.seq {
			*waiter.outcome = outcome
			close(waiter.ch)
		} else {
			still = append(still, waiter)
		}
	}
	if len(still) == 0 {
		delete(j.waiters, p.key)
	} else {
		j.waiters[p.key] = still
	}
}

// try writes what identity should hold in p's room, computed just before each write, until a read after
// the write finds nothing new to write. The basis is read from the database once (or not at all when the
// request brought one), again only when the session changed shape. Returns how it ended (SyncResult) and,
// when it is worth another try, after how long.
func (w *participantWriter) try(identity string, p *writerPass) (time.Duration, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	var written *participantDesire
	for changes := 0; changes < maxDesireChanges; {
		if p.basis == nil {
			if err := w.readBasis(ctx, identity, p); err != nil {
				return 0, err
			}
		}
		desire, ok := w.desires.desiredParticipant(p.key.channelID, identity, *p.basis)
		if !ok {
			p.basis = nil
			continue
		}
		if written != nil && written.equal(desire) {
			return 0, nil
		}
		if !w.acquire() {
			return 0, errWriterStopped
		}
		err := w.sfu.updateParticipant(ctx, p.key.serverID, p.key.channelID, p.key.instanceID, &livekit.UpdateParticipantRequest{
			Identity: identity, Permission: desire.permission, Attributes: desire.attributes,
		})
		w.releaseSlot()
		p.absent = errors.Is(err, errParticipantAbsent)
		switch {
		case err == nil:
			written = &desire
			changes++
		case p.absent:
			if p.absentTries >= len(w.absentRetry) {
				// Not there: its join webhook, or the next sweep, checks the connection when it comes.
				return 0, errParticipantAbsent
			}
			p.absentTries++
			return w.absentRetry[p.absentTries-1], errParticipantAbsent
		default:
			if p.errorTries >= len(w.errorRetry) {
				w.logf("[voice] participant write failed identity=%s channel=%s: %v", identity, p.key.channelID, err)
				w.reportFailure(identity, p.key.channelID, err)
				return 0, err
			}
			p.errorTries++
			return w.errorRetry[p.errorTries-1], err
		}
	}
	return 0, nil
}

func (w *participantWriter) readBasis(ctx context.Context, identity string, p *writerPass) error {
	if p.reads >= maxBasisReads {
		return errBasisUnavailable
	}
	if !w.acquire() {
		return errWriterStopped
	}
	basis, ok := w.desires.participantBasis(ctx, p.key.serverID, p.key.channelID, identity)
	w.releaseSlot()
	p.reads++
	if !ok {
		return errBasisUnavailable
	}
	p.basis = &basis
	return nil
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
