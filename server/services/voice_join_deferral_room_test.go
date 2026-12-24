package services

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"
)

// A join waiting on a read keeps the user's connection only while their call is where it was asked from. Kicked or
// moved meanwhile, they still counted as on their way back: nothing took them out of the room (review 2026-12-23).

// failingReads is a channel reader a test can break.
type failingReads struct {
	ChannelGetter
	broken atomic.Bool
}

func (c *failingReads) GetByID(ctx context.Context, id string) (*models.Channel, error) {
	if c.broken.Load() {
		return nil, errors.New("database is locked")
	}
	return c.ChannelGetter.GetByID(ctx, id)
}

// deferralRoom is "moved" in ch-a from the app "phone", as call "j1", on a LiveKit that knows who is where.
func deferralRoom(t *testing.T, retry time.Duration) (*voiceService, *handoverSFU, *failingReads) {
	t.Helper()
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	reads := &failingReads{ChannelGetter: svc.channelGetter}
	svc.channelGetter = reads
	svc.joinRetryDelays = []time.Duration{retry, time.Hour}
	svc.mu.Lock()
	svc.states["moved"].OwnerApp, svc.states["moved"].JoinID = "phone", "j1"
	svc.mu.Unlock()
	return svc, sfu, reads
}

// deferJoinInto leaves a join into ch-a waiting for its next try.
func deferJoinInto(t *testing.T, svc *voiceService, reads *failingReads, app, joinID, intent string) {
	t.Helper()
	reads.broken.Store(true)
	defer reads.broken.Store(false)
	err := svc.JoinVoice(ws.VoiceJoin{UserID: "moved", Username: "moved", ChannelID: "ch-a", App: app, JoinID: joinID, Intent: intent})
	if !errors.Is(err, ErrVoiceJoinDeferred) {
		t.Fatalf("join: %v, want it deferred", err)
	}
}

func kick(t *testing.T, svc *voiceService) {
	t.Helper()
	if err := svc.AdminDisconnectUser(context.Background(), "mover", "moved"); err != nil {
		t.Fatalf("disconnect: %v", err)
	}
}

func TestDeferredJoin_ShouldNotKeepAUserInTheRoomTheirCallLeft(t *testing.T) {
	calls := map[string]func(*testing.T, *voiceService, *failingReads){
		"the call's own app reconnecting": func(t *testing.T, svc *voiceService, reads *failingReads) {
			deferJoinInto(t, svc, reads, "phone", "j1", ws.VoiceIntentReassert)
		},
		"another app taking over": func(t *testing.T, svc *voiceService, reads *failingReads) {
			deferJoinInto(t, svc, reads, "desktop", "j2", ws.VoiceIntentJoin)
		},
	}
	leaves := map[string]struct {
		act  func(*testing.T, *voiceService)
		into string
	}{
		"kicked":                {kick, ""},
		"channel access lost":   {func(_ *testing.T, svc *voiceService) { svc.DisconnectUserFromChannel("moved", "ch-a", leaveWhy{}) }, ""},
		"moved by a moderator":  {func(t *testing.T, svc *voiceService) { move(t, svc, "ch-b") }, "ch-b"},
		"removed from a server": {func(_ *testing.T, svc *voiceService) { svc.DisconnectUserFromServer("moved", "srv1", leaveWhy{}) }, ""},
	}
	for call, wait := range calls {
		for leave, tc := range leaves {
			t.Run(leave+"/"+call, func(t *testing.T) {
				svc, sfu, reads := deferralRoom(t, time.Hour)
				wait(t, svc, reads)

				tc.act(t, svc)

				waitFor(t, "the user out of the room", func() bool { return !sfu.isIn("ch-a", "moved") })
				if tc.into != "" {
					waitFor(t, "the engine in the target", func() bool { return sfu.isIn(tc.into, "moved") })
				}
			})
		}
	}
}

// The reads still fail at the next try: the app hears what became of its call then, not after the last one.
func TestDeferredJoin_ShouldBeAnsweredWithoutAReadOnceItsCallIsSettled(t *testing.T) {
	tests := []struct {
		name string
		act  func(*testing.T, *voiceService)
		op   string
		sent int // with the event the change itself sent
	}{
		{"kicked", kick, ws.OpVoiceForceDisconnect, 2},
		{"moved by a moderator", func(t *testing.T, svc *voiceService) { move(t, svc, "ch-b") }, ws.OpVoiceForceMove, 2},
		{"taken over by another app", func(_ *testing.T, svc *voiceService) {
			svc.mu.Lock()
			defer svc.mu.Unlock()
			svc.calls.recordFate("moved", "j1", fateReplaced, time.Now())
			svc.states["moved"].OwnerApp, svc.states["moved"].JoinID, svc.states["moved"].ChannelID = "desktop", "j2", "ch-b"
		}, ws.OpVoiceReplaced, 1},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			svc, sfu, reads := deferralRoom(t, 50*time.Millisecond)
			sfu.mu.Lock()
			sfu.follow = false
			sfu.mu.Unlock()
			deferJoinInto(t, svc, reads, "phone", "j1", ws.VoiceIntentReassert)

			tc.act(t, svc)
			reads.broken.Store(true)

			waitFor(t, "the answer", func() bool { return len(sfu.eventsFor("moved", tc.op)) == tc.sent })
			svc.mu.RLock()
			_, waiting := svc.joinAttempts["moved"]
			svc.mu.RUnlock()
			if waiting || svc.belongsInRoom("moved", "ch-a") {
				t.Fatalf("join still waiting: %v; user still wanted in the room they left: %v", waiting, svc.belongsInRoom("moved", "ch-a"))
			}
		})
	}
}

// After a restart no call is known: a connection whose join waits is a user in the middle of a call.
func TestDeferredJoin_ShouldKeepTheConnectionOfAUserComingBack(t *testing.T) {
	svc, sfu, reads := deferralRoom(t, time.Hour)
	svc.mu.Lock()
	delete(svc.states, "moved")
	svc.mu.Unlock()
	deferJoinInto(t, svc, reads, "phone", "j1", ws.VoiceIntentReassert)

	svc.removeParticipantFromLiveKit("srv1", "ch-a", "moved", "")

	if !sfu.isIn("ch-a", "moved") {
		t.Fatal("the user was taken out of the call they are coming back to")
	}
}
