package services

import "time"

const (
	// voiceEndMemory: long enough for a dropped app to come back and ask, short enough to say nothing
	// about a later call.
	voiceEndMemory = 2 * time.Minute
	// replacedCallMemory: devices sleep through a takeover for longer than an end is remembered.
	replacedCallMemory = 24 * time.Hour
	// An honest app has one or two leaves in flight, and each of the user's apps lost at most its last call.
	maxSeenLeaves    = 16
	maxReplacedCalls = 8
)

// endedCall is how and when a user's last call ended.
type endedCall struct {
	kind   string // models.VoiceEnd*
	at     time.Time
	joinID string
}

// replacedCall is a call another app of the user took over.
type replacedCall struct {
	joinID string
	at     time.Time
}

// voiceCallMemory is what is kept of a user's calls after they end or change hands, so a late or
// stale message is answered for the call it names. Guarded by voiceService.mu.
type voiceCallMemory struct {
	ended    map[string]endedCall            // userID → the last call's end
	leaves   map[string]map[string]time.Time // userID → leave id → first seen
	replaced map[string][]replacedCall       // userID → calls taken over
}

func newVoiceCallMemory() voiceCallMemory {
	return voiceCallMemory{
		ended:    make(map[string]endedCall),
		leaves:   make(map[string]map[string]time.Time),
		replaced: make(map[string][]replacedCall),
	}
}

func (m *voiceCallMemory) recordEnd(userID, kind, joinID string, now time.Time) {
	m.ended[userID] = endedCall{kind: kind, at: now, joinID: joinID}
}

func (m *voiceCallMemory) forgetEnd(userID string) {
	delete(m.ended, userID)
}

// lastEnd is the end of userID's last call, if within voiceEndMemory.
func (m *voiceCallMemory) lastEnd(userID string, now time.Time) (endedCall, bool) {
	e, ok := m.ended[userID]
	if !ok || now.Sub(e.at) >= voiceEndMemory {
		return endedCall{}, false
	}
	return e, true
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

// rememberReplaced records that app's call joinID went to another app. A call of a client before
// ownership has no app or id to be named by again.
func (m *voiceCallMemory) rememberReplaced(userID, app, joinID string, now time.Time) {
	if app == "" || joinID == "" {
		return
	}
	kept := m.replaced[userID]
	if len(kept) >= maxReplacedCalls {
		kept = kept[len(kept)-maxReplacedCalls+1:]
	}
	m.replaced[userID] = append(kept, replacedCall{joinID: joinID, at: now})
}

// wasReplaced reports whether the call joinID was taken over, by the id alone: a reloaded page
// recovers its call under the id as a new app.
func (m *voiceCallMemory) wasReplaced(userID, joinID string, now time.Time) bool {
	if joinID == "" {
		return false
	}
	for _, r := range m.replaced[userID] {
		if r.joinID == joinID && now.Sub(r.at) < replacedCallMemory {
			return true
		}
	}
	return false
}

// prune forgets what has outlived its memory.
func (m *voiceCallMemory) prune(now time.Time) {
	for userID, e := range m.ended {
		if now.Sub(e.at) >= voiceEndMemory {
			delete(m.ended, userID)
		}
	}
	for userID, seen := range m.leaves {
		for id, at := range seen {
			if now.Sub(at) >= voiceEndMemory {
				delete(seen, id)
			}
		}
		if len(seen) == 0 {
			delete(m.leaves, userID)
		}
	}
	for userID, calls := range m.replaced {
		kept := calls[:0]
		for _, r := range calls {
			if now.Sub(r.at) < replacedCallMemory {
				kept = append(kept, r)
			}
		}
		if len(kept) == 0 {
			delete(m.replaced, userID)
		} else {
			m.replaced[userID] = kept
		}
	}
}
