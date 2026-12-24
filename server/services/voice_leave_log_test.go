package services

import (
	"context"
	"fmt"
	"testing"
	"testing/synctest"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"
)

// A user reported dropping out of voice and the admin log could not say why: a hang-up, a closed tab,
// an AFK timeout and a kick all left the same rows. Every way out names itself now.

// leaves returns the "left voice" rows, the ones an operator filters for.
func (c *captureLogger) leaves() []capturedLog {
	var out []capturedLog
	for _, e := range c.entries {
		if e.category == models.LogCategoryVoice && e.metadata["reason"] != "" {
			out = append(out, e)
		}
	}
	return out
}

func requireOneLeave(t *testing.T, logger *captureLogger, reason, source, channelID string) map[string]string {
	t.Helper()
	got := logger.leaves()
	if len(got) != 1 {
		t.Fatalf("%d leave rows, want 1: %v", len(got), got)
	}
	e := got[0]
	if e.message != "left voice: "+reason || e.metadata["reason"] != reason || e.metadata["source"] != source ||
		e.metadata["channel_id"] != channelID || e.userID != "insider" {
		t.Fatalf("row %+v, want insider leaving %s for %s by the %s", e, channelID, reason, source)
	}
	return e.metadata
}

func TestLeaveLog_NamesWhatEndedTheCall(t *testing.T) {
	appSays := func(reason string) func(*audienceHarness) {
		return func(h *audienceHarness) {
			h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPC, ChannelID: openCh, LeaveID: "l1", JoinID: "j1", Reason: reason})
		}
	}
	for name, tc := range map[string]struct {
		end            func(*audienceHarness)
		reason, source string
	}{
		"the hang-up button":        {appSays("hang_up"), models.VoiceLeaveHangUp, "app"},
		"a switch that left first":  {appSays("switch_fallback"), models.VoiceLeaveSwitchFallback, "app"},
		"the tab closed":            {appSays("tab_closed"), models.VoiceLeaveTabClosed, "app"},
		"a client without reasons":  {appSays(""), models.VoiceLeaveNotReported, "app"},
		"a reason we do not know":   {appSays("evil\nrow"), models.VoiceLeaveUnrecognized, "app"},
		"an app naming a moderator": {appSays("moderator"), models.VoiceLeaveUnrecognized, "app"},
		"removed from the server": {func(h *audienceHarness) {
			h.svc.DisconnectUserFromServer("insider", audServer, leaveWhy{reason: models.VoiceLeaveServerRemoved})
		}, models.VoiceLeaveServerRemoved, "server"},
		"the server deleted": {func(h *audienceHarness) { disconnectServerVoiceParticipants(h.svc, audServer, "admin") },
			models.VoiceLeaveServerDeleted, "server"},
		"the channel deleted": {func(h *audienceHarness) { h.svc.FinishChannelDelete(audServer, openCh, "admin") },
			models.VoiceLeaveChannelDeleted, "server"},
		"the account removed": {func(h *audienceHarness) { h.svc.DisconnectUser("insider", "admin") },
			models.VoiceLeaveAccountRemoved, "server"},
		"a DM call": {func(h *audienceHarness) { h.svc.BeginDMCall("dm", "insider", "") },
			models.VoiceLeaveDMCall, "server"},
		"a join elsewhere": {func(h *audienceHarness) { h.joinAs("insider", hiddenCh, appPC, ws.VoiceIntentJoin, "j2") },
			models.VoiceLeaveChannelSwitch, "server"},
		"another device joining elsewhere": {func(h *audienceHarness) { h.joinAs("insider", hiddenCh, appPhone, ws.VoiceIntentJoin, "j2") },
			models.VoiceLeaveOtherDevice, "server"},
		"another device joining the same channel": {func(h *audienceHarness) { h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "j2") },
			models.VoiceLeaveTakenOver, "server"},
	} {
		t.Run(name, func(t *testing.T) {
			h := newAudienceHarness(t)
			t.Cleanup(h.svc.Stop)
			h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "j1")
			logger := &captureLogger{}
			h.svc.SetAppLogger(logger)

			tc.end(h)

			requireOneLeave(t, logger, tc.reason, tc.source, openCh)
		})
	}
}

func TestLeaveLog_NamesTheModerator(t *testing.T) {
	h := newAudienceHarness(t)
	t.Cleanup(h.svc.Stop)
	h.join("insider", openCh)
	logger := &captureLogger{}
	h.svc.SetAppLogger(logger)

	if err := h.svc.AdminDisconnectUser(context.Background(), "admin", "insider"); err != nil {
		t.Fatal(err)
	}

	if meta := requireOneLeave(t, logger, models.VoiceLeaveModerator, "server", openCh); meta["actor_id"] != "admin" {
		t.Fatalf("actor %q, want admin", meta["actor_id"])
	}
}

func TestLeaveLog_NamesWhoEndedTheCallFromOutside(t *testing.T) {
	for reason, remove := range map[string]func(*audienceHarness){
		models.VoiceLeaveAccountRemoved: func(h *audienceHarness) { h.svc.DisconnectUser("insider", "admin") },
		models.VoiceLeaveChannelDeleted: func(h *audienceHarness) { h.svc.FinishChannelDelete(audServer, openCh, "admin") },
		models.VoiceLeaveServerDeleted:  func(h *audienceHarness) { disconnectServerVoiceParticipants(h.svc, audServer, "admin") },
	} {
		t.Run(reason, func(t *testing.T) {
			h := newAudienceHarness(t)
			t.Cleanup(h.svc.Stop)
			h.join("insider", openCh)
			logger := &captureLogger{}
			h.svc.SetAppLogger(logger)

			remove(h)

			if meta := requireOneLeave(t, logger, reason, "server", openCh); meta["actor_id"] != "admin" {
				t.Fatalf("actor %q, want admin", meta["actor_id"])
			}
		})
	}
}

func TestLeaveLog_SaysHowLongAnAFKUserWasIdle(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := afkCall(t)
		logger := &captureLogger{}
		h.svc.SetAppLogger(logger)
		time.Sleep(time.Hour)

		h.svc.sweepAFKUsers()

		if meta := requireOneLeave(t, logger, models.VoiceLeaveAFK, "server", openCh); meta["idle_seconds"] != "3600" {
			t.Fatalf("idle %q, want 3600", meta["idle_seconds"])
		}
	})
}

func TestLeaveLog_NamesALostPermission(t *testing.T) {
	svc, _ := newTimerTestVoiceService(nil, 0) // resolver returns 0 perms → no ConnectVoice
	svc.states["insider"] = &models.VoiceState{UserID: "insider", ChannelID: openCh, ServerID: audServer}
	logger := &captureLogger{}
	svc.SetAppLogger(logger)

	svc.EnforceChannelVoicePermissions(openCh)

	requireOneLeave(t, logger, models.VoiceLeavePermissionLost, "server", openCh)
}

// A reconnect re-asserting the call, or the same leave arriving twice, ends nothing.
func TestLeaveLog_IsSilentWhenNoCallEnds(t *testing.T) {
	h := newAudienceHarness(t)
	t.Cleanup(h.svc.Stop)
	h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "j1")
	logger := &captureLogger{}
	h.svc.SetAppLogger(logger)

	h.joinAs("insider", openCh, appPC, ws.VoiceIntentReassert, "j1")
	h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPhone, ChannelID: openCh, LeaveID: "l0", JoinID: "other", Reason: "hang_up"})
	h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPC, ChannelID: openCh, LeaveID: "l1", JoinID: "j1", Reason: "hang_up"})
	h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPC, ChannelID: openCh, LeaveID: "l1", JoinID: "j1", Reason: "hang_up"}) // its HTTP copy

	requireOneLeave(t, logger, models.VoiceLeaveHangUp, "app", openCh)
}

// A reloaded page is a new app picking up the same call: nothing ended.
func TestLeaveLog_IsSilentWhenAReloadedPageRecoversItsCall(t *testing.T) {
	h := newAudienceHarness(t)
	t.Cleanup(h.svc.Stop)
	h.joinAs("insider", openCh, "page-1", ws.VoiceIntentJoin, "j1")
	logger := &captureLogger{}
	h.svc.SetAppLogger(logger)

	h.joinAs("insider", openCh, "page-2", ws.VoiceIntentJoin, "j1")

	if h.owner("insider", "page-2") != models.VoiceOwnerThis {
		t.Fatal("the reloaded page did not get its call back")
	}
	if got := logger.leaves(); len(got) != 0 {
		t.Fatalf("a reload was logged as a leave: %v", got)
	}
}

// notices counts the rows saying some leave rows are missing.
func (c *captureLogger) notices() int {
	n := 0
	for _, e := range c.entries {
		if e.metadata["per_day"] != "" {
			n++
		}
	}
	return n
}

// Joining two channels in turn costs an app nothing, and every join ended a call with a row.
func TestLeaveLog_AUserLoopingThroughChannelsIsCapped(t *testing.T) {
	h := newAudienceHarness(t)
	t.Cleanup(h.svc.Stop)
	logger := &captureLogger{}
	h.svc.SetAppLogger(logger)
	channels := []string{openCh, hiddenCh}

	for i := range 100 {
		h.joinAs("insider", channels[i%2], appPC, ws.VoiceIntentJoin, fmt.Sprintf("j%d", i))
	}

	if got := len(logger.leaves()); got != leaveRowsPerMinute || logger.notices() != 1 {
		t.Fatalf("%d leave rows and %d notices, want %d and 1", got, logger.notices(), leaveRowsPerMinute)
	}
	if err := h.svc.AdminDisconnectUser(context.Background(), "admin", "insider"); err != nil {
		t.Fatal(err)
	}
	rows := logger.leaves()
	if last := rows[len(rows)-1]; last.metadata["reason"] != models.VoiceLeaveModerator {
		t.Fatalf("the kick after the cap is missing, last row %+v", last)
	}
}

func TestLeaveLog_CapsOnlyWhatAUserCanRepeat(t *testing.T) {
	for name, tc := range map[string]struct {
		why    leaveWhy
		capped bool
	}{
		"an app's leave":         {appLeave("hang_up"), true},
		"an unreported leave":    {appLeave(""), true},
		"a channel switch":       {leaveWhy{reason: models.VoiceLeaveChannelSwitch}, true},
		"another device":         {leaveWhy{reason: models.VoiceLeaveOtherDevice}, true},
		"the call taken over":    {leaveWhy{reason: models.VoiceLeaveTakenOver}, true},
		"a DM call":              {leaveWhy{reason: models.VoiceLeaveDMCall}, true},
		"kicking oneself":        {leaveWhy{reason: models.VoiceLeaveModerator, actorID: "u"}, true},
		"a moderator":            {leaveWhy{reason: models.VoiceLeaveModerator, actorID: "admin"}, false},
		"AFK":                    {leaveWhy{reason: models.VoiceLeaveAFK}, false},
		"a lost permission":      {leaveWhy{reason: models.VoiceLeavePermissionLost}, false},
		"a removed account":      {leaveWhy{reason: models.VoiceLeaveAccountRemoved, actorID: "admin"}, false},
		"leaving the server":     {leaveWhy{reason: models.VoiceLeaveLeftServer}, true},
		"kicked from a server":   {leaveWhy{reason: models.VoiceLeaveServerRemoved, actorID: "admin"}, false},
		"deleting one's server":  {leaveWhy{reason: models.VoiceLeaveServerDeleted, actorID: "u"}, true},
		"a deleted server":       {leaveWhy{reason: models.VoiceLeaveServerDeleted, actorID: "owner"}, false},
		"deleting one's channel": {leaveWhy{reason: models.VoiceLeaveChannelDeleted, actorID: "u"}, true},
		"a deleted channel":      {leaveWhy{reason: models.VoiceLeaveChannelDeleted, actorID: "admin"}, false},
	} {
		t.Run(name, func(t *testing.T) {
			logger := &captureLogger{}
			svc := &voiceService{appLogger: logger}

			for range leaveRowsPerMinute + 5 {
				svc.logLeave(&models.VoiceState{UserID: "u"}, tc.why)
			}

			want := leaveRowsPerMinute + 5
			if tc.capped {
				want = leaveRowsPerMinute
			}
			if got := len(logger.leaves()); got != want {
				t.Fatalf("%d rows, want %d", got, want)
			}
		})
	}
}

func TestLeaveLog_TheCapIsPerUserAndRunsOut(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		logger := &captureLogger{}
		svc := &voiceService{appLogger: logger}
		leaves := func(userID string, n int) int {
			before := len(logger.leaves())
			for range n {
				svc.logLeave(&models.VoiceState{UserID: userID}, appLeave("hang_up"))
			}
			return len(logger.leaves()) - before
		}

		if got := leaves("u", 50); got != leaveRowsPerMinute {
			t.Fatalf("first minute: %d rows, want %d", got, leaveRowsPerMinute)
		}
		if got := leaves("other", 1); got != 1 {
			t.Fatal("one user's cap silenced another")
		}
		total := leaveRowsPerMinute
		for range 60 {
			time.Sleep(time.Minute)
			total += leaves("u", 50)
		}
		if total != leaveRowsPerDay {
			t.Fatalf("an hour of looping left %d rows, want the daily %d", total, leaveRowsPerDay)
		}

		svc.leaveLog.prune(time.Now())
		if got := leaves("u", 1); got != 0 {
			t.Fatal("pruning gave back a day that is not over")
		}
		time.Sleep(24 * time.Hour)
		svc.leaveLog.prune(time.Now())
		if len(svc.leaveLog.users) != 0 {
			t.Fatalf("%d users remembered after their day", len(svc.leaveLog.users))
		}
		if got := leaves("u", 1); got != 1 {
			t.Fatal("the next day's leave is not logged")
		}
	})
}
