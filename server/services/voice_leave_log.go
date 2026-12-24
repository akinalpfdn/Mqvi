// Package services — why a user left voice, for the admin log.
package services

import (
	"fmt"
	"strconv"
	"sync"
	"time"

	"github.com/akinalp/mqvi/models"
)

// leaveWhy is why a call ended: a models.VoiceLeave* reason, whether the user's own app gave it, and
// whoever removed the user or their account, or deleted the channel or server, if anyone.
type leaveWhy struct {
	reason  string
	byApp   bool
	actorID string
}

// appLeave is a leave the user's app asked for. An unknown reason is recorded as such and never
// refused: a client newer than the server must still be able to leave.
func appLeave(reason string) leaveWhy {
	switch {
	case reason == "":
		reason = models.VoiceLeaveNotReported
	case !models.VoiceAppLeaveReasons[reason]:
		reason = models.VoiceLeaveUnrecognized
	}
	return leaveWhy{reason: reason, byApp: true}
}

// Leave rows a user can cause at will, per user: each is a 30-day app_logs row, and a join/leave loop
// would bury the drop an operator is looking for. Far above what switching channels by hand takes.
const (
	leaveRowsPerMinute = 10
	leaveRowsPerDay    = 200
)

// repeatable reports whether userID can end their calls this way as often as they like, alone: a
// server owner can kick themselves, or delete the channel they are in. What someone else or the
// server decided is always logged.
func (w leaveWhy) repeatable(userID string) bool {
	switch w.reason {
	case models.VoiceLeaveChannelSwitch, models.VoiceLeaveOtherDevice, models.VoiceLeaveTakenOver, models.VoiceLeaveDMCall,
		models.VoiceLeaveLeftServer:
		return true
	}
	return w.byApp || w.actorID == userID
}

// leaveLogBudget is each user's allowance of repeatable leave rows. The zero value is ready to use;
// its lock is taken with voiceService.mu held, never the other way round.
type leaveLogBudget struct {
	mu    sync.Mutex
	users map[string]*logBudget
}

// take spends one row of userID's; first marks the first refusal of a window.
func (b *leaveLogBudget) take(userID string, now time.Time) (ok, first bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	budget := b.users[userID]
	if budget == nil {
		if b.users == nil {
			b.users = make(map[string]*logBudget)
		}
		budget = &logBudget{}
		b.users[userID] = budget
	}
	return budget.take(now, leaveRowsPerMinute, leaveRowsPerDay)
}

// prune forgets users whose day is over: their next row starts a new one anyway.
func (b *leaveLogBudget) prune(now time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for userID, budget := range b.users {
		if now.Sub(budget.day.start) >= 24*time.Hour {
			delete(b.users, userID)
		}
	}
}

// logLeave records why the call in state ended. Calls the sweeps reap are logged there instead.
// state must be out of s.states already, or s.mu held.
func (s *voiceService) logLeave(state *models.VoiceState, why leaveWhy) {
	if s.appLogger == nil {
		return
	}
	userID := state.UserID
	if why.repeatable(userID) {
		ok, first := s.leaveLog.take(userID, time.Now())
		if first {
			// In the log itself: missing rows must not read as calls that never ended.
			s.appLogger.Log(models.LogLevelWarn, models.LogCategoryVoice, &userID, nil, "left voice: too many rows, some are not logged",
				map[string]string{"per_minute": strconv.Itoa(leaveRowsPerMinute), "per_day": strconv.Itoa(leaveRowsPerDay)})
		}
		if !ok {
			return
		}
	}
	source := "server"
	if why.byApp {
		source = "app"
	}
	meta := map[string]string{
		"reason": why.reason, "source": source,
		"server_id": state.ServerID, "channel_id": state.ChannelID, "channel_name": state.ChannelName,
	}
	if why.actorID != "" {
		meta["actor_id"] = why.actorID
	}
	if why.reason == models.VoiceLeaveAFK {
		meta["idle_seconds"] = fmt.Sprintf("%.0f", time.Since(state.LastActivity).Seconds())
	}
	s.appLogger.Log(models.LogLevelInfo, models.LogCategoryVoice, &userID, nil, "left voice: "+why.reason, meta)
}
