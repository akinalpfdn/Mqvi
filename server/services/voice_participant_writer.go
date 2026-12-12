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
// writing and again after, and writes again while it changed. A participant not in the room yet (a
// websocket join ahead of its LiveKit connect) is tried again for a few seconds; the sweep covers the rest.
type participantWriter struct {
	desires participantDesires
	sfu     participantUpdater
	stopped <-chan struct{}
	logf    func(format string, args ...any)

	// absentRetry spaces the tries for a participant not in the room yet.
	absentRetry []time.Duration
	// errorRetry spaces the tries after a transient SFU error.
	errorRetry []time.Duration

	mu   sync.Mutex
	jobs map[string]*writerJob // identity -> its queue
}

// participantDesires answers what identity should hold in channelID's room. ok is false when it cannot
// be decided now (a read failed): nothing is written.
type participantDesires interface {
	desiredParticipant(ctx context.Context, channelID, identity string) (participantDesire, bool)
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

// writerJob is one identity's queue: the rooms asked for, and the waiters of each.
type writerJob struct {
	running bool
	pending map[writerKey]uint64 // room -> the latest request's number
	waiters map[writerKey][]writerWaiter
	seq     uint64
}

type writerWaiter struct {
	seq uint64
	ch  chan struct{}
}

var (
	defaultAbsentRetry = []time.Duration{250 * time.Millisecond, 500 * time.Millisecond, time.Second, 2 * time.Second}
	defaultErrorRetry  = []time.Duration{250 * time.Millisecond, 250 * time.Millisecond}
)

// maxDesireChanges bounds the writes of one pass while the desired state keeps changing under it.
const maxDesireChanges = 3

func newParticipantWriter(desires participantDesires, sfu participantUpdater, stopped <-chan struct{}) *participantWriter {
	return &participantWriter{
		desires:     desires,
		sfu:         sfu,
		stopped:     stopped,
		logf:        log.Printf,
		absentRetry: defaultAbsentRetry,
		errorRetry:  defaultErrorRetry,
		jobs:        map[string]*writerJob{},
	}
}

// Sync asks for identity's participant in channelID's room to be written. It returns at once.
func (w *participantWriter) Sync(serverID, channelID, identity string) {
	w.request(serverID, channelID, identity)
}

// SyncWait is Sync, returning once a pass that started after the call has finished (or ctx ends).
func (w *participantWriter) SyncWait(ctx context.Context, serverID, channelID, identity string) {
	done := w.request(serverID, channelID, identity)
	select {
	case <-done:
	case <-ctx.Done():
	case <-w.stopped:
	}
}

// participantRef names a participant in a channel's room.
type participantRef struct{ serverID, channelID, identity string }

// SyncAllWait asks for every ref at once and returns when all of their passes have finished (or ctx ends).
func (w *participantWriter) SyncAllWait(ctx context.Context, refs []participantRef) {
	dones := make([]<-chan struct{}, 0, len(refs))
	for _, r := range refs {
		dones = append(dones, w.request(r.serverID, r.channelID, r.identity))
	}
	for _, done := range dones {
		select {
		case <-done:
		case <-ctx.Done():
			return
		case <-w.stopped:
			return
		}
	}
}

func (w *participantWriter) request(serverID, channelID, identity string) <-chan struct{} {
	key := writerKey{serverID, channelID}
	ch := make(chan struct{})
	w.mu.Lock()
	defer w.mu.Unlock()
	job := w.jobs[identity]
	if job == nil {
		job = &writerJob{pending: map[writerKey]uint64{}, waiters: map[writerKey][]writerWaiter{}}
		w.jobs[identity] = job
	}
	job.seq++
	job.pending[key] = job.seq
	job.waiters[key] = append(job.waiters[key], writerWaiter{seq: job.seq, ch: ch})
	if !job.running {
		job.running = true
		go w.run(identity, job)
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
		delete(job.pending, key)
		w.mu.Unlock()

		w.pass(identity, key)

		w.mu.Lock()
		var still []writerWaiter
		for _, waiter := range job.waiters[key] {
			if waiter.seq <= seq {
				close(waiter.ch)
			} else {
				still = append(still, waiter)
			}
		}
		job.waiters[key] = still
		w.mu.Unlock()
	}
}

// pass writes what identity should hold in the room, read just before each write, until a read after
// the write finds nothing new to write.
func (w *participantWriter) pass(identity string, key writerKey) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	var written *participantDesire
	absentTries, errorTries := 0, 0
	for changes := 0; changes < maxDesireChanges; {
		desire, ok := w.desires.desiredParticipant(ctx, key.channelID, identity)
		if !ok || (written != nil && written.equal(desire)) {
			return
		}
		err := w.sfu.updateParticipant(ctx, key.serverID, key.channelID, &livekit.UpdateParticipantRequest{
			Identity: identity, Permission: desire.permission, Attributes: desire.attributes,
		})
		switch {
		case err == nil:
			written = &desire
			changes++
		case errors.Is(err, errParticipantAbsent):
			if absentTries >= len(w.absentRetry) || !w.sleep(w.absentRetry[absentTries]) {
				return // not there: the token it connects with, or the next sweep, carries the state
			}
			absentTries++
		default:
			if errorTries >= len(w.errorRetry) || !w.sleep(w.errorRetry[errorTries]) {
				w.logf("[voice] participant write failed identity=%s channel=%s: %v", identity, key.channelID, err)
				return
			}
			errorTries++
		}
	}
}

// sleep waits d; false when the service stopped first.
func (w *participantWriter) sleep(d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return true
	case <-w.stopped:
		return false
	}
}
