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
}

// voiceCallMemory keeps the fate of a user's past calls and the leave ids seen, so a late or stale
// message is answered for the call it names. Guarded by voiceService.mu.
type voiceCallMemory struct {
	fates  map[string][]callFate           // userID → past calls, oldest first
	leaves map[string]map[string]time.Time // userID → leave id → first seen
}

func newVoiceCallMemory() voiceCallMemory {
	return voiceCallMemory{
		fates:  make(map[string][]callFate),
		leaves: make(map[string]map[string]time.Time),
	}
}

// recordFate remembers what became of call joinID. A call with no join id (a client before
// ownership) cannot be named again, so there is nothing to keep.
func (m *voiceCallMemory) recordFate(userID, joinID, kind string, now time.Time) {
	if joinID == "" {
		return
	}
	m.forgetFate(userID, joinID)
	kept := m.fates[userID]
	if len(kept) >= maxCallFates {
		kept = kept[len(kept)-maxCallFates+1:]
	}
	m.fates[userID] = append(kept, callFate{joinID: joinID, kind: kind, at: now})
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
func (m *voiceCallMemory) fate(userID, joinID string, now time.Time) (string, bool) {
	if joinID == "" {
		return "", false
	}
	for _, f := range m.fates[userID] {
		if f.joinID == joinID && now.Sub(f.at) < callFateMemory {
			return f.kind, true
		}
	}
	return "", false
}

// wasReplaced reports whether call joinID was taken over by another app.
func (m *voiceCallMemory) wasReplaced(userID, joinID string, now time.Time) bool {
	kind, ok := m.fate(userID, joinID, now)
	return ok && kind == fateReplaced
}

// endedOnPurpose reports whether call joinID ended by a leave or a removal (not a reap).
func (m *voiceCallMemory) endedOnPurpose(userID, joinID string, now time.Time) bool {
	kind, ok := m.fate(userID, joinID, now)
	return ok && (kind == models.VoiceEndLeft || kind == models.VoiceEndRemoved)
}

// firstSightOfLeave records leaveID and reports whether it is new. An empty id (a client before leave
// ids) is always new.
func (m *voiceCallMemory) firstSightOfLeave(userID, leaveID string, now time.Time) bool {
	if leaveID == "" {
		return true
	}
	seen := m.leaves[userID]
	if _, ok := seen[leaveID]; ok {
		return false
	}
	if seen == nil {
		seen = make(map[string]time.Time)
		m.leaves[userID] = seen
	}
	if len(seen) >= maxSeenLeaves {
		oldest, oldestAt := "", now
		for id, at := range seen {
			if at.Before(oldestAt) {
				oldest, oldestAt = id, at
			}
		}
		delete(seen, oldest)
	}
	seen[leaveID] = now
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
		for id, at := range seen {
			if now.Sub(at) >= leaveIDMemory {
				delete(seen, id)
			}
		}
		if len(seen) == 0 {
			delete(m.leaves, userID)
		}
	}
}
