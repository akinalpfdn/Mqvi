package services

import (
	"time"

	"github.com/akinalp/mqvi/models"
)

const (
	// callFateMemory: devices sleep through a kick or a takeover for hours.
	callFateMemory = 24 * time.Hour
	// leaveIDMemory: long enough for both copies of a leave to arrive.
	leaveIDMemory = 2 * time.Minute
	// An honest app has one or two leaves in flight; a user starts few calls a day.
	maxSeenLeaves = 16
	maxCallFates  = 16
)

// fateReplaced: another app took the call over. The other fates are models.VoiceEnd*.
const fateReplaced = "replaced"

// callFate is what became of a user's call, named by its join id.
type callFate struct {
	joinID string
	kind   string
	at     time.Time
	// A reap is recoverable only for the remainder of the original AFK interval.
	serverID     string
	channelID    string
	channelName  string
	afk          *models.VoiceAFKKick
	ownerApp     string
	lastActivity time.Time
}

// seenLeave is a leave id and when it first arrived.
type seenLeave struct {
	id string
	at time.Time
}

// voiceCallMemory keeps the fate of a user's past calls and the leave ids seen, so a late or stale
// message is answered for the call it names. Guarded by voiceService.mu.
type voiceCallMemory struct {
	fates  map[string][]callFate  // userID → past calls, oldest first
	leaves map[string][]seenLeave // userID → leave ids, oldest first
}

func newVoiceCallMemory() voiceCallMemory {
	return voiceCallMemory{
		fates:  make(map[string][]callFate),
		leaves: make(map[string][]seenLeave),
	}
}

// recordFate remembers what became of call joinID. A call with no join id (a client before
// ownership) cannot be named again, so there is nothing to keep.
func (m *voiceCallMemory) recordFate(userID, joinID, kind string, now time.Time) {
	m.remember(userID, callFate{joinID: joinID, kind: kind, at: now})
}

func (m *voiceCallMemory) remember(userID string, f callFate) {
	if f.joinID == "" {
		return
	}
	m.forgetFate(userID, f.joinID)
	kept := m.fates[userID]
	if len(kept) >= maxCallFates {
		kept = kept[len(kept)-maxCallFates+1:]
	}
	m.fates[userID] = append(kept, f)
}

// forgetFate drops call joinID's fate: the call is live again.
func (m *voiceCallMemory) forgetFate(userID, joinID string) {
	kept := m.fates[userID][:0]
	for _, f := range m.fates[userID] {
		if f.joinID != joinID {
			kept = append(kept, f)
		}
	}
	if len(kept) == 0 {
		delete(m.fates, userID)
	} else {
		m.fates[userID] = kept
	}
}

// fate is what became of call joinID, if remembered.
func (m *voiceCallMemory) fate(userID, joinID string, now time.Time) (callFate, bool) {
	if joinID == "" {
		return callFate{}, false
	}
	for _, f := range m.fates[userID] {
		if f.joinID == joinID && now.Sub(f.at) < callFateMemory {
			return f, true
		}
	}
	return callFate{}, false
}

// recordAFK keeps "removed" for older clients, with the same notice for both recovery paths.
func (m *voiceCallMemory) recordAFK(userID string, notice models.VoiceAFKKick, now time.Time) {
	m.remember(userID, callFate{joinID: notice.JoinID, kind: models.VoiceEndRemoved, at: now, afk: &notice})
}

// startCall restores only this join's clock. A different call taking its place
// must also retire the old recovery, even if its device wakes after the new call ends.
func (m *voiceCallMemory) startCall(userID, joinID string, now time.Time) time.Time {
	activity := now
	for i, f := range m.fates[userID] {
		if f.kind != models.VoiceEndReaped || now.Sub(f.at) >= callFateMemory {
			continue
		}
		if f.joinID != joinID {
			m.fates[userID][i].kind = fateReplaced
		} else if !f.lastActivity.IsZero() {
			activity = f.lastActivity
		}
	}
	m.forgetFate(userID, joinID)
	return activity
}

// firstSightOfLeave records leaveID and reports whether it is new. An empty id (a client before leave
// ids) is always new.
func (m *voiceCallMemory) firstSightOfLeave(userID, leaveID string, now time.Time) bool {
	if leaveID == "" {
		return true
	}
	seen := m.leaves[userID]
	for _, l := range seen {
		if l.id == leaveID {
			return false
		}
	}
	// The oldest goes by order of arrival: leaves in one clock tick carry the same time.
	if len(seen) >= maxSeenLeaves {
		seen = seen[len(seen)-maxSeenLeaves+1:]
	}
	m.leaves[userID] = append(seen, seenLeave{id: leaveID, at: now})
	return true
}

// prune forgets what has outlived its memory.
func (m *voiceCallMemory) prune(now time.Time) {
	for userID, fates := range m.fates {
		kept := fates[:0]
		for _, f := range fates {
			if now.Sub(f.at) < callFateMemory {
				kept = append(kept, f)
			}
		}
		if len(kept) == 0 {
			delete(m.fates, userID)
		} else {
			m.fates[userID] = kept
		}
	}
	for userID, seen := range m.leaves {
		kept := seen[:0]
		for _, l := range seen {
			if now.Sub(l.at) < leaveIDMemory {
				kept = append(kept, l)
			}
		}
		if len(kept) == 0 {
			delete(m.leaves, userID)
		} else {
			m.leaves[userID] = kept
		}
	}
}
