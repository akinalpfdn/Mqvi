package services

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"
)

// A user's call belongs to the running app that joined it (the websocket's instance_id). Before, the
// server kept one call per user with no owner: joining from a second device left the first one in
// voice, sharing its screen, and a stale device's re-assert or leave could take the call back or end
// it. These cover each decision of the join, the leave and the signals that only the owner may get.

const (
	appPhone = "app-phone"
	appPC    = "app-pc"
)

func (h *audienceHarness) joinFrom(userID, channelID, app, intent string) {
	h.t.Helper()
	h.joinAs(userID, channelID, app, intent, "")
}

// joinAs is joinFrom naming the join (ws.VoiceJoinData.JoinID).
func (h *audienceHarness) joinAs(userID, channelID, app, intent, joinID string) {
	h.t.Helper()
	if err := h.svc.JoinVoice(ws.VoiceJoin{
		UserID: userID, Username: userID, DisplayName: userID, ChannelID: channelID, App: app, Intent: intent,
		JoinID: joinID,
	}); err != nil {
		h.t.Fatalf("join %s → %s from %q: %v", userID, channelID, app, err)
	}
}

func (h *audienceHarness) owner(userID, app string) string {
	h.t.Helper()
	return h.svc.VoiceSelf(userID, app, "").Owner
}

func countOp(events []ws.Event, op string) int {
	n := 0
	for _, e := range events {
		if e.Op == op {
			n++
		}
	}
	return n
}

// replacedTo returns the voice_replaced events sent to one app of the user.
func replacedTo(h *audienceHarness, userID, app string) []ws.VoiceReplacedData {
	var out []ws.VoiceReplacedData
	for _, e := range h.log.toApp(userID, app) {
		if e.Op == ws.OpVoiceReplaced {
			out = append(out, e.Data.(ws.VoiceReplacedData))
		}
	}
	return out
}

// ─── Join ───

func TestOwnership_TheJoiningAppOwnsANewCall(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinFrom("insider", openCh, appPhone, ws.VoiceIntentJoin)

	if got := h.owner("insider", appPhone); got != models.VoiceOwnerThis {
		t.Fatalf("the joining app sees owner %q, want this", got)
	}
	if got := h.owner("insider", appPC); got != models.VoiceOwnerOther {
		t.Fatalf("another app sees owner %q, want other", got)
	}
}

func TestOwnership_ARe_assertWithNoCallCreatesIt(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinFrom("insider", openCh, appPhone, ws.VoiceIntentReassert)

	if got := h.owner("insider", appPhone); got != models.VoiceOwnerThis {
		t.Fatalf("owner %q after a re-assert with no call, want this", got)
	}
}

// The April 2026 rule: the same app coming back — on a new socket, re-asserting or joining again —
// changes nothing and tells no one.
func TestOwnership_TheOwningAppComingBackChangesNothing(t *testing.T) {
	for _, intent := range []string{ws.VoiceIntentReassert, ws.VoiceIntentJoin, ""} {
		h := newAudienceHarness(t)
		h.joinFrom("insider", openCh, appPhone, ws.VoiceIntentJoin)
		h.join("member", openCh)
		h.log.reset()

		h.joinFrom("insider", openCh, appPhone, intent)

		if events := h.log.to("insider"); len(events) != 0 {
			t.Fatalf("intent %q: the owning app was sent %s", intent, opsOf(events))
		}
		if events := h.log.to("member"); len(events) != 0 {
			t.Fatalf("intent %q: the channel was sent %s", intent, opsOf(events))
		}
		if got := h.owner("insider", appPhone); got != models.VoiceOwnerThis {
			t.Fatalf("intent %q: owner %q, want this", intent, got)
		}
	}
}

// A client that names no app keeps the rules it had, on either side.
func TestOwnership_AnUnnamedClientKeepsTheOldRules(t *testing.T) {
	t.Run("an unnamed call is adopted by the first app that re-registers it", func(t *testing.T) {
		h := newAudienceHarness(t)
		h.join("insider", openCh) // no app
		h.log.reset()

		h.joinFrom("insider", openCh, appPhone, ws.VoiceIntentReassert)

		if events := h.log.to("insider"); len(events) != 0 {
			t.Fatalf("adopting the call sent %s", opsOf(events))
		}
		if got := h.owner("insider", appPC); got != models.VoiceOwnerOther {
			t.Fatalf("after adoption another app sees owner %q, want other", got)
		}
	})
	t.Run("an unnamed client re-registering a named call changes nothing", func(t *testing.T) {
		h := newAudienceHarness(t)
		h.joinFrom("insider", openCh, appPhone, ws.VoiceIntentJoin)
		h.log.reset()

		h.join("insider", openCh) // no app

		if events := h.log.to("insider"); len(events) != 0 {
			t.Fatalf("an unnamed re-register sent %s", opsOf(events))
		}
		if got := h.owner("insider", appPhone); got != models.VoiceOwnerThis {
			t.Fatalf("owner %q after an unnamed re-register, want this", got)
		}
	})
}

// The device test of 2026-12-04: the phone in voice and sharing, the PC joins the same channel.
func TestOwnership_AJoinFromAnotherAppTakesTheCallOverInPlace(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinFrom("insider", openCh, appPhone, ws.VoiceIntentJoin)
	h.join("member", openCh)
	muted, streaming, quality := true, true, "1080p"
	if err := h.svc.UpdateStateFrom("insider", appPhone, ws.VoiceStateUpdateRequestData{IsMuted: &muted, IsStreaming: &streaming, ShareQuality: &quality}); err != nil {
		t.Fatal(err)
	}
	h.svc.applyVoiceModeration(context.Background(), audServer, "insider", models.VoiceModeration{ServerDeafened: true})
	h.svc.mu.Lock()
	h.svc.states["insider"].IsServerMuted = true // the SFU half of a server mute is not under test
	h.svc.mu.Unlock()
	h.svc.WatchScreenShare("member", "insider", true)
	h.log.reset()

	if err := h.svc.JoinVoice(ws.VoiceJoin{
		UserID: "insider", Username: "insider", DisplayName: "insider", ChannelID: openCh,
		IsDeafened: true, App: appPC, Intent: ws.VoiceIntentJoin,
	}); err != nil {
		t.Fatal(err)
	}

	t.Run("only the phone is told, once, naming the call", func(t *testing.T) {
		got := replacedTo(h, "insider", appPhone)
		if len(got) != 1 || got[0].ChannelID != openCh {
			t.Fatalf("the phone got %+v, want one voice_replaced for %s", got, openCh)
		}
		if n := len(replacedTo(h, "insider", appPC)) + len(replacedTo(h, "insider", "")); n != 0 {
			t.Fatalf("voice_replaced also reached the PC or every connection (%d)", n)
		}
	})
	t.Run("the PC owns the call", func(t *testing.T) {
		if got := h.owner("insider", appPC); got != models.VoiceOwnerThis {
			t.Fatalf("PC sees owner %q, want this", got)
		}
	})
	t.Run("what belonged to the phone goes, what the server decided stays", func(t *testing.T) {
		st := h.svc.GetUserVoiceState("insider")
		if st.IsMuted || !st.IsDeafened {
			t.Errorf("mute/deafen = %v/%v, want the PC's false/true", st.IsMuted, st.IsDeafened)
		}
		if st.IsStreaming || st.ShareQuality != "" {
			t.Errorf("the phone's share survived: streaming=%v quality=%q", st.IsStreaming, st.ShareQuality)
		}
		if !st.IsServerMuted || !st.IsServerDeafened {
			t.Errorf("server mute/deafen = %v/%v, want both kept", st.IsServerMuted, st.IsServerDeafened)
		}
		if n := h.svc.GetScreenShareViewerCount("insider"); n != 0 {
			t.Errorf("the phone's share still has %d viewers", n)
		}
	})
	t.Run("the channel sees one update, no leave or join", func(t *testing.T) {
		var actions []string
		for _, e := range h.log.to("member") {
			if e.Op == ws.OpVoiceStateUpdate {
				d := e.Data.(ws.VoiceStateUpdateBroadcast)
				if d.UserID == "insider" {
					actions = append(actions, d.Action)
				}
			}
		}
		if len(actions) != 1 || actions[0] != "update" {
			t.Fatalf("member saw %v for the takeover, want [update]", actions)
		}
		if countOp(h.log.to("member"), ws.OpScreenShareViewerUpdate) == 0 {
			t.Fatal("the viewer was not told the share ended")
		}
	})
}

// Mobile apps update a few days after the server. An old app sends no intent; one waking up and
// re-registering the call another device took over must not end that device's call (user, 2026-12-04).
func TestOwnership_AnotherAppWithNoIntentDoesNotTakeTheCallOver(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinFrom("insider", openCh, appPC, ws.VoiceIntentJoin)
	h.join("member", openCh)
	h.log.reset()

	h.joinFrom("insider", openCh, appPhone, "")

	if got := h.owner("insider", appPC); got != models.VoiceOwnerThis {
		t.Fatalf("PC sees owner %q after an old app's re-register, want this", got)
	}
	if n := len(h.log.to("insider")) + len(h.log.to("member")); n != 0 {
		t.Fatalf("an old app's re-register sent %d events", n)
	}
}

// Another channel is a move today too; the app that held the call is now told, instead of being left
// looking connected to a room it was taken out of.
func TestOwnership_AnotherAppWithNoIntentElsewhereEndsTheOldCall(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinFrom("insider", openCh, appPC, ws.VoiceIntentJoin)
	h.log.reset()

	h.joinFrom("insider", otherCh, appPhone, "")

	if got := replacedTo(h, "insider", appPC); len(got) != 1 || got[0].ChannelID != openCh {
		t.Fatalf("the PC got %+v, want one voice_replaced for %s", got, openCh)
	}
	if st := h.svc.GetUserVoiceState("insider"); st == nil || st.ChannelID != otherCh {
		t.Fatalf("state %+v, want the call in %s", st, otherCh)
	}
}

func TestOwnership_AJoinFromAnotherAppElsewhereEndsTheOldCall(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinFrom("insider", openCh, appPhone, ws.VoiceIntentJoin)
	h.log.reset()

	h.joinFrom("insider", otherCh, appPC, ws.VoiceIntentJoin)

	got := replacedTo(h, "insider", appPhone)
	if len(got) != 1 || got[0].ChannelID != openCh {
		t.Fatalf("the phone got %+v, want one voice_replaced for %s", got, openCh)
	}
	if st := h.svc.GetUserVoiceState("insider"); st == nil || st.ChannelID != otherCh {
		t.Fatalf("state %+v, want the call in %s", st, otherCh)
	}
	if got := h.owner("insider", appPC); got != models.VoiceOwnerThis {
		t.Fatalf("PC sees owner %q, want this", got)
	}
}

// A device that lost the call coming back — a websocket reconnect, an SFU drop — takes nothing back.
func TestOwnership_AStaleAppsRe_assertTakesNothingBack(t *testing.T) {
	for _, channel := range []string{openCh, hiddenCh} {
		h := newAudienceHarness(t)
		h.joinFrom("insider", openCh, appPhone, ws.VoiceIntentJoin)
		h.joinFrom("insider", openCh, appPC, ws.VoiceIntentJoin)
		h.join("member", openCh)
		h.log.reset()

		h.joinFrom("insider", channel, appPhone, ws.VoiceIntentReassert)

		if st := h.svc.GetUserVoiceState("insider"); st == nil || st.ChannelID != openCh {
			t.Fatalf("re-assert of %s: state %+v, want the PC's call in %s untouched", channel, st, openCh)
		}
		if got := h.owner("insider", appPC); got != models.VoiceOwnerThis {
			t.Fatalf("re-assert of %s: PC sees owner %q, want this", channel, got)
		}
		if got := replacedTo(h, "insider", appPhone); len(got) != 1 {
			t.Fatalf("re-assert of %s: the phone got %+v, want one voice_replaced", channel, got)
		}
		if n := len(h.log.toApp("insider", appPC)) + len(h.log.to("member")); n != 0 {
			t.Fatalf("re-assert of %s: %d events reached the PC or the channel", channel, n)
		}
	}
}

// ─── Leave and state updates ───

func TestOwnership_LeaveEndsOnlyThisAppsCallThere(t *testing.T) {
	cases := []struct {
		name      string
		app       string
		channelID string
		wantLeft  bool
	}{
		{"the owning app, its channel", appPhone, openCh, true},
		{"the owning app, no channel named", appPhone, "", true},
		{"the owning app, a channel it moved out of", appPhone, hiddenCh, false},
		{"another app of the user", appPC, openCh, false},
		{"a client that names no app", "", "", true},
	}
	for _, c := range cases {
		h := newAudienceHarness(t)
		h.joinFrom("insider", openCh, appPhone, ws.VoiceIntentJoin)

		left := h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: c.app, ChannelID: c.channelID})

		inVoice := h.svc.GetUserVoiceState("insider") != nil
		if left != c.wantLeft || inVoice == c.wantLeft {
			t.Errorf("%s: left=%v inVoice=%v, want left=%v", c.name, left, inVoice, c.wantLeft)
		}
	}
}

func TestOwnership_AStaleAppsLeaveDoesNotEndTheNewCall(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinFrom("insider", openCh, appPhone, ws.VoiceIntentJoin)
	h.joinFrom("insider", openCh, appPC, ws.VoiceIntentJoin)

	if h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPhone, ChannelID: openCh}) {
		t.Fatal("the phone's late leave ended the PC's call")
	}
	if h.svc.GetUserVoiceState("insider") == nil {
		t.Fatal("the PC's call is gone")
	}
}

func TestOwnership_AStaleAppsStateUpdateIsIgnored(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinFrom("insider", openCh, appPhone, ws.VoiceIntentJoin)
	h.joinFrom("insider", openCh, appPC, ws.VoiceIntentJoin)
	streaming := true
	if err := h.svc.UpdateStateFrom("insider", appPC, ws.VoiceStateUpdateRequestData{IsStreaming: &streaming}); err != nil {
		t.Fatal(err)
	}
	h.log.reset()

	stopped := false
	if err := h.svc.UpdateStateFrom("insider", appPhone, ws.VoiceStateUpdateRequestData{IsStreaming: &stopped}); err != nil {
		t.Fatal(err)
	}

	if !h.svc.GetUserVoiceState("insider").IsStreaming {
		t.Fatal("the phone's share ending turned off the PC's share")
	}
	if events := h.log.to("member"); len(events) != 0 {
		t.Fatalf("the channel was sent %s for a stale app's update", opsOf(events))
	}
}

func TestOwnership_AnotherAppsLeaveKeepsThisAppsDeferredJoin(t *testing.T) {
	h := newAudienceHarness(t)
	h.svc.mu.Lock()
	h.svc.joinAttempts["insider"] = joinAttempt{gen: 1, channelID: openCh, app: appPhone}
	h.svc.mu.Unlock()

	h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPC})

	h.svc.mu.Lock()
	_, kept := h.svc.joinAttempts["insider"]
	h.svc.mu.Unlock()
	if !kept {
		t.Fatal("another app's leave cancelled the phone's join")
	}

	h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPhone})

	h.svc.mu.Lock()
	_, kept = h.svc.joinAttempts["insider"]
	h.svc.mu.Unlock()
	if kept {
		t.Fatal("the phone's own leave left its join waiting")
	}
}

// ─── Signals for the app holding the call ───

func TestOwnership_AMoveReachesOnlyTheAppInTheCall(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinFrom("wanderer", openCh, appPhone, ws.VoiceIntentJoin)
	h.log.reset()

	if err := h.svc.MoveUser(context.Background(), "admin", "wanderer", hiddenCh); err != nil {
		t.Fatal(err)
	}

	if n := countOp(h.log.toApp("wanderer", appPhone), ws.OpVoiceForceMove); n != 1 {
		t.Fatalf("the app in the call got %d force moves, want 1", n)
	}
	if n := countOp(h.log.toApp("wanderer", ""), ws.OpVoiceForceMove); n != 0 {
		t.Fatalf("a force move went to every connection of the user (%d)", n)
	}
}

func TestOwnership_ADisconnectReachesOnlyTheAppInTheCall(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinFrom("member", openCh, appPhone, ws.VoiceIntentJoin)
	h.log.reset()

	if err := h.svc.AdminDisconnectUser(context.Background(), "admin", "member"); err != nil {
		t.Fatal(err)
	}

	if n := countOp(h.log.toApp("member", appPhone), ws.OpVoiceForceDisconnect); n != 1 {
		t.Fatalf("the app in the call got %d force disconnects, want 1", n)
	}
	if n := countOp(h.log.toApp("member", ""), ws.OpVoiceForceDisconnect); n != 0 {
		t.Fatalf("a force disconnect went to every connection of the user (%d)", n)
	}
}

func TestOwnership_AnUnnamedCallsSignalsReachEveryConnection(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("wanderer", openCh) // no app
	h.log.reset()

	if err := h.svc.MoveUser(context.Background(), "admin", "wanderer", hiddenCh); err != nil {
		t.Fatal(err)
	}

	if n := countOp(h.log.toApp("wanderer", ""), ws.OpVoiceForceMove); n != 1 {
		t.Fatalf("the unnamed call's force move reached every connection %d times, want 1", n)
	}
}

// ─── Self ───

func TestOwnership_SelfWithNoCall(t *testing.T) {
	h := newAudienceHarness(t)
	if got := h.svc.VoiceSelf("insider", appPhone, ""); got != (models.VoiceSelf{Owner: models.VoiceOwnerNone}) {
		t.Fatalf("self = %+v, want owner none", got)
	}
}

func TestOwnership_SelfNamesTheCall(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinFrom("insider", otherCh, appPhone, ws.VoiceIntentJoin)

	got := h.svc.VoiceSelf("insider", appPhone, "")
	if got.ChannelID != otherCh || got.ServerID != otherSrv || got.Owner != models.VoiceOwnerThis {
		t.Fatalf("self = %+v, want %s on %s owned by this app", got, otherCh, otherSrv)
	}
}

// ─── Why the last call ended ───
//
// An app whose connection dropped asks the server what became of its call. A call the server reaped
// as abandoned is rejoined; one ended on purpose is not. Before, a drop that landed after a reap was
// answered "drop", where it used to rejoin.

func TestOwnership_SelfSaysTheUserLeft(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "j1")
	h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPhone, ChannelID: openCh, JoinID: "j1"})

	if got := h.svc.VoiceSelf("insider", appPhone, "j1").Ended; got != models.VoiceEndLeft {
		t.Fatalf("ended = %q, want left", got)
	}
}

func TestOwnership_SelfSaysTheUserWasRemoved(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("member", openCh, appPhone, ws.VoiceIntentJoin, "j1")
	if err := h.svc.AdminDisconnectUser(context.Background(), "admin", "member"); err != nil {
		t.Fatal(err)
	}

	if got := h.svc.VoiceSelf("member", appPhone, "j1").Ended; got != models.VoiceEndRemoved {
		t.Fatalf("ended = %q, want removed", got)
	}
}

func TestOwnership_SelfSaysTheCallWasReaped(t *testing.T) {
	sfu := newCountingSFU(t) // room open, nobody in it
	s, _ := sfuHarness(t, sfu)
	putInVoice(s, "u1", "ch1")
	s.mu.Lock()
	s.states["u1"].JoinID = "j1"
	s.mu.Unlock()
	expireGrace(s, "u1")

	s.sweepOrphanStates()

	if got := s.VoiceSelf("u1", appPhone, "j1").Ended; got != models.VoiceEndReaped {
		t.Fatalf("ended = %q, want reaped", got)
	}
}

// One slot per user was overwritten by the user's next call: a kick on the phone was forgotten once
// the PC's call ended, and the phone, waking, set the call up again.
func TestOwnership_SelfReportsOnlyTheCallAskedAbout(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "j1")
	h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPhone, ChannelID: openCh, LeaveID: "l1", JoinID: "j1"})
	h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "j2")
	if err := h.svc.AdminDisconnectUser(context.Background(), "admin", "insider"); err != nil {
		t.Fatal(err)
	}

	if got := h.svc.VoiceSelf("insider", appPhone, "j1").Ended; got != models.VoiceEndLeft {
		t.Fatalf("the phone's call reads %q, want left", got)
	}
	if got := h.svc.VoiceSelf("insider", appPC, "j2").Ended; got != models.VoiceEndRemoved {
		t.Fatalf("the PC's call reads %q, want removed", got)
	}
	if got := h.svc.VoiceSelf("insider", appPC, "j3").Ended; got != "" {
		t.Fatalf("a call never seen reads %q, want nothing", got)
	}
}

func TestOwnership_AFateIsForgottenAfterADay(t *testing.T) {
	h := newAudienceHarness(t)
	h.svc.mu.Lock()
	h.svc.calls.recordFate("insider", "j1", models.VoiceEndLeft, time.Now().Add(-callFateMemory))
	h.svc.mu.Unlock()

	if got := h.svc.VoiceSelf("insider", appPhone, "j1").Ended; got != "" {
		t.Fatalf("ended = %q for a call that ended %s ago, want nothing", got, callFateMemory)
	}
}

// A reaped call set up again by its re-assert is live: its fate goes.
func TestOwnership_ACallSetUpAgainForgetsItsFate(t *testing.T) {
	h := newAudienceHarness(t)
	h.svc.mu.Lock()
	h.svc.calls.recordFate("insider", "j1", models.VoiceEndReaped, time.Now())
	h.svc.mu.Unlock()

	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentReassert, "j1")

	h.svc.mu.Lock()
	_, remembered := h.svc.calls.fate("insider", "j1", time.Now())
	h.svc.mu.Unlock()
	if remembered {
		t.Fatal("the call set up again kept its fate")
	}
}

// A leave comes over the websocket and over HTTP. The user leaving and coming straight back to the
// same channel must not lose the new call to the copy that arrived second.
func TestOwnership_ALeaveIsActedOnOnce(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinFrom("insider", openCh, appPhone, ws.VoiceIntentJoin)

	if !h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPhone, ChannelID: openCh, LeaveID: "leave-1"}) {
		t.Fatal("the first copy did not end the call")
	}
	h.joinFrom("insider", openCh, appPhone, ws.VoiceIntentJoin)

	if h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPhone, ChannelID: openCh, LeaveID: "leave-1"}) {
		t.Fatal("the second copy of an earlier leave ended the call made since")
	}
	if h.svc.GetUserVoiceState("insider") == nil {
		t.Fatal("the new call is gone")
	}
	if !h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPhone, ChannelID: openCh, LeaveID: "leave-2"}) {
		t.Fatal("a new leave did not end the call")
	}
}

func TestOwnership_LeaveIDsAreBoundedAndForgotten(t *testing.T) {
	h := newAudienceHarness(t)
	for i := 0; i < maxSeenLeaves+5; i++ {
		h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPhone, ChannelID: openCh, LeaveID: fmt.Sprintf("leave-%d", i)})
	}
	h.svc.mu.Lock()
	kept := len(h.svc.calls.leaves["insider"])
	h.svc.calls.prune(time.Now().Add(leaveIDMemory))
	_, remembered := h.svc.calls.leaves["insider"]
	h.svc.mu.Unlock()

	if kept != maxSeenLeaves {
		t.Fatalf("kept %d leave ids, want %d", kept, maxSeenLeaves)
	}
	if remembered {
		t.Fatal("leave ids outlived leaveIDMemory")
	}
}

// Leaves arriving in one clock tick carry the same time; the bound must hold and drop the oldest, or
// the second copy of the newest leave could end a call made since.
func TestOwnership_LeaveIDsOfOneInstantDropTheOldest(t *testing.T) {
	m := newVoiceCallMemory()
	now := time.Now()
	for i := range maxSeenLeaves + 5 {
		m.firstSightOfLeave("u", fmt.Sprintf("leave-%d", i), now)
	}

	if got := len(m.leaves["u"]); got != maxSeenLeaves {
		t.Fatalf("kept %d leave ids, want %d", got, maxSeenLeaves)
	}
	for i := 5; i < maxSeenLeaves+5; i++ {
		if m.firstSightOfLeave("u", fmt.Sprintf("leave-%d", i), now) {
			t.Fatalf("leave-%d, among the newest, was forgotten", i)
		}
	}
	if !m.firstSightOfLeave("u", "leave-4", now) {
		t.Fatal("the oldest leave id was kept past the bound")
	}
}

// ─── A re-assert from an app that was away ───
//
// An app's socket comes back and it re-asserts the channel it thinks it is in, before it hears
// anything. A re-assert treated as a join moved a user back out of a channel an admin moved them to,
// and set up again a call an admin, or the user, had ended.

func TestOwnership_ARe_assertAfterAMoveFollowsTheMove(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("wanderer", openCh, appPhone, ws.VoiceIntentJoin, "j1")
	if err := h.svc.MoveUser(context.Background(), "admin", "wanderer", hiddenCh); err != nil {
		t.Fatal(err)
	}
	h.log.reset() // the move signal went to the app's dead socket

	h.joinAs("wanderer", openCh, appPhone, ws.VoiceIntentReassert, "j1")

	if got := h.svc.VoiceSelf("wanderer", appPhone, "").ChannelID; got != hiddenCh {
		t.Fatalf("the re-assert put the user in %q, want them left in %q", got, hiddenCh)
	}
	var moves []ws.VoiceForceMoveData
	for _, e := range h.log.toApp("wanderer", appPhone) {
		if e.Op == ws.OpVoiceForceMove {
			moves = append(moves, e.Data.(ws.VoiceForceMoveData))
		}
	}
	if len(moves) != 1 || moves[0].ChannelID != hiddenCh || moves[0].ServerID != audServer {
		t.Fatalf("the app was told %+v, want one move to %s", moves, hiddenCh)
	}
	if events := h.log.to("member"); len(events) != 0 {
		t.Fatalf("the channel the user was moved out of was sent %s", opsOf(events))
	}
}

func TestOwnership_ARe_assertAfterAnEndOnPurposeStaysEnded(t *testing.T) {
	ends := map[string]func(h *audienceHarness){
		"removed by an admin": func(h *audienceHarness) {
			if err := h.svc.AdminDisconnectUser(context.Background(), "admin", "member"); err != nil {
				t.Fatal(err)
			}
		},
		"left by the user": func(h *audienceHarness) { h.svc.LeaveVoice(ws.VoiceLeave{UserID: "member"}) },
	}
	for name, end := range ends {
		h := newAudienceHarness(t)
		h.joinAs("member", openCh, appPhone, ws.VoiceIntentJoin, "j1")
		end(h)
		h.log.reset()

		h.joinAs("member", openCh, appPhone, ws.VoiceIntentReassert, "j1")

		if got := h.owner("member", appPhone); got != models.VoiceOwnerNone {
			t.Fatalf("%s: the re-assert set the call up again (owner %q)", name, got)
		}
		if n := countOp(h.log.toApp("member", appPhone), ws.OpVoiceForceDisconnect); n != 1 {
			t.Fatalf("%s: the app was told to drop the call %d times, want 1", name, n)
		}
		if events := h.log.to("insider"); len(events) != 0 {
			t.Fatalf("%s: the channel was sent %s", name, opsOf(events))
		}

		// Joining again is a new call, as any join is.
		h.joinAs("member", openCh, appPhone, ws.VoiceIntentJoin, "j2")
		if got := h.owner("member", appPhone); got != models.VoiceOwnerThis {
			t.Fatalf("%s: a join after the end left owner %q, want this", name, got)
		}
	}
}

// What the April 2026 fix keeps: a call the server dropped without anyone asking — reaped as
// abandoned, or lost to a restart — is set up again by the app that still has it.
func TestOwnership_ARe_assertSetsUpACallTheServerDropped(t *testing.T) {
	cases := map[string]callFate{
		"reaped":              {joinID: "j1", kind: models.VoiceEndReaped, at: time.Now()},
		"ended a day ago":     {joinID: "j1", kind: models.VoiceEndRemoved, at: time.Now().Add(-callFateMemory)},
		"unknown (a restart)": {},
	}
	for name, fate := range cases {
		h := newAudienceHarness(t)
		if fate.kind != "" {
			h.svc.mu.Lock()
			h.svc.calls.recordFate("member", fate.joinID, fate.kind, fate.at)
			h.svc.mu.Unlock()
		}

		h.joinAs("member", openCh, appPhone, ws.VoiceIntentReassert, "j1")

		if got := h.svc.VoiceSelf("member", appPhone, "j1"); got.Owner != models.VoiceOwnerThis || got.ChannelID != openCh {
			t.Fatalf("%s: self = %+v, want the call back in %s", name, got, openCh)
		}
	}
}

// A client released before ownership names no app (see ws.Client.voiceApp), so a reload — a new page —
// still mutes and leaves the call the old page joined. Bound to the old page, both were ignored.
func TestOwnership_AnOldClientAfterAReloadStillMutesAndLeaves(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("member", openCh) // the page that joined
	h.join("member", openCh) // the reloaded page re-registering it
	muted := true

	if err := updateWithoutApp(h.svc, "member", &muted, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	if st := h.svc.GetUserVoiceState("member"); st == nil || !st.IsMuted {
		t.Fatalf("the reloaded page's mute was not applied: %+v", st)
	}
	if err := leaveWithoutApp(h.svc, "member"); err != nil {
		t.Fatal(err)
	}
	if st := h.svc.GetUserVoiceState("member"); st != nil {
		t.Fatalf("the reloaded page's leave was ignored: still in %s", st.ChannelID)
	}
}

// ─── A join lost on the way ───
//
// A join sent into a closed or half-open socket never arrives, though the app is in the new room. When
// the socket is back the app re-asserts the call it joined; the server must not take that for an app
// that was moved or kicked while away — it pulled the user back to the old channel, or out of voice.

func TestOwnership_ARe_assertOfASwitchWhoseJoinWasLostAppliesTheSwitch(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "j1")
	h.log.reset() // the switch's leave and join went into a dead socket

	h.joinAs("insider", hiddenCh, appPhone, ws.VoiceIntentReassert, "j2")

	if got := h.svc.VoiceSelf("insider", appPhone, ""); got.Owner != models.VoiceOwnerThis || got.ChannelID != hiddenCh {
		t.Fatalf("self = %+v, want the call in %s, where the app is", got, hiddenCh)
	}
	if n := countOp(h.log.toApp("insider", appPhone), ws.OpVoiceForceMove); n != 0 {
		t.Fatalf("the app was sent back %d times", n)
	}
}

func TestOwnership_ARe_assertOfAJoinLostAfterALeaveAppliesTheJoin(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "j1")
	h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPhone, ChannelID: openCh, LeaveID: "l1"}) // reached the server over HTTP
	h.log.reset()

	h.joinAs("insider", hiddenCh, appPhone, ws.VoiceIntentReassert, "j2")

	if got := h.svc.VoiceSelf("insider", appPhone, ""); got.Owner != models.VoiceOwnerThis || got.ChannelID != hiddenCh {
		t.Fatalf("self = %+v, want the call in %s", got, hiddenCh)
	}
	if n := countOp(h.log.toApp("insider", appPhone), ws.OpVoiceForceDisconnect); n != 0 {
		t.Fatalf("the app was told to drop the call it just joined (%d)", n)
	}
}

// A lost join is still a join: it is authorized as one.
func TestOwnership_ARe_assertOfALostJoinIsAuthorized(t *testing.T) {
	connect := models.PermViewChannel | models.PermConnectVoice | models.PermSpeak
	svc, _ := newAuthzVoiceService(t, grants{"u1:vc": connect})
	if err := svc.JoinVoice(ws.VoiceJoin{UserID: "u1", ChannelID: "vc", App: appPhone, Intent: ws.VoiceIntentJoin, JoinID: "j1"}); err != nil {
		t.Fatal(err)
	}

	err := svc.JoinVoice(ws.VoiceJoin{UserID: "u1", ChannelID: "vc2", App: appPhone, Intent: ws.VoiceIntentReassert, JoinID: "j2"})

	if !errors.Is(err, ErrVoiceJoinRefused) {
		t.Fatalf("a re-assert into a channel the user may not connect to returned %v, want refused", err)
	}
	if st := svc.GetUserVoiceState("u1"); st == nil || st.ChannelID != "vc" {
		t.Fatalf("the refused join moved the user: %+v", st)
	}
}

// The admin's move keeps the call's join id, so the re-assert that follows is still recognised.
func TestOwnership_AMoveKeepsTheCallsJoinID(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("wanderer", openCh, appPhone, ws.VoiceIntentJoin, "j1")
	if err := h.svc.MoveUser(context.Background(), "admin", "wanderer", hiddenCh); err != nil {
		t.Fatal(err)
	}

	if st := h.svc.GetUserVoiceState("wanderer"); st == nil || st.JoinID != "j1" {
		t.Fatalf("after the move the call is %+v, want join id j1", st)
	}
}

// ─── A call another app took over ───
//
// The phone sleeps in a call, the PC takes it over and later leaves. The phone wakes and re-asserts
// the call it had: it never saw voice_replaced. Read as a join that died with its socket, it joined
// the user again from a phone in a pocket, microphone open.

func TestOwnership_AnAppWhoseCallWasTakenOverDoesNotRejoinAfterTheOtherLeft(t *testing.T) {
	takeovers := map[string]string{"in the same channel": openCh, "in another channel": hiddenCh}
	for name, pcChannel := range takeovers {
		h := newAudienceHarness(t)
		h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "phone-1")
		h.joinAs("insider", pcChannel, appPC, ws.VoiceIntentJoin, "pc-1")
		h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPC, ChannelID: pcChannel, LeaveID: "l1", JoinID: "pc-1"})
		h.log.reset()

		h.joinAs("insider", openCh, appPhone, ws.VoiceIntentReassert, "phone-1")

		if st := h.svc.GetUserVoiceState("insider"); st != nil {
			t.Fatalf("%s: the woken phone is in voice again, in %s", name, st.ChannelID)
		}
		if got := replacedTo(h, "insider", appPhone); len(got) != 1 {
			t.Fatalf("%s: the phone was told it lost the call %d times, want 1", name, len(got))
		}
		if events := h.log.to("member"); len(events) != 0 {
			t.Fatalf("%s: the channel was sent %s", name, opsOf(events))
		}
		if got := h.svc.VoiceSelf("insider", appPhone, "phone-1").Owner; got != models.VoiceOwnerOther {
			t.Fatalf("%s: the phone asking about its call is told owner %q, want other", name, got)
		}
	}
}

// Devices sleep for hours: a kick or a takeover is remembered for a day, not two minutes.
func TestOwnership_AKickIsRememberedWhileADeviceSleeps(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("member", openCh, appPhone, ws.VoiceIntentJoin, "j1")
	if err := h.svc.AdminDisconnectUser(context.Background(), "admin", "member"); err != nil {
		t.Fatal(err)
	}
	h.svc.mu.Lock()
	h.svc.calls.recordFate("member", "j1", models.VoiceEndRemoved, time.Now().Add(-time.Hour))
	h.svc.mu.Unlock()

	h.joinAs("member", openCh, appPhone, ws.VoiceIntentReassert, "j1")

	if st := h.svc.GetUserVoiceState("member"); st != nil {
		t.Fatalf("an hour later the phone's re-assert undid the kick: %+v", st)
	}
}

// The phone was kicked; the user then joined on the PC and left. The phone wakes.
func TestOwnership_AKickOutlivesTheUsersNextCall(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("member", openCh, appPhone, ws.VoiceIntentJoin, "j1")
	if err := h.svc.AdminDisconnectUser(context.Background(), "admin", "member"); err != nil {
		t.Fatal(err)
	}
	h.joinAs("member", openCh, appPC, ws.VoiceIntentJoin, "j2")
	h.svc.LeaveVoice(ws.VoiceLeave{UserID: "member", App: appPC, ChannelID: openCh, LeaveID: "l1", JoinID: "j2"})

	h.joinAs("member", openCh, appPhone, ws.VoiceIntentReassert, "j1")

	if st := h.svc.GetUserVoiceState("member"); st != nil {
		t.Fatalf("the phone's re-assert undid its kick: %+v", st)
	}
}

func TestOwnership_ATakeoverIsRememberedForADay(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "phone-1")
	h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "pc-1")
	h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPC, ChannelID: openCh, LeaveID: "l1", JoinID: "pc-1"})
	age := func(by time.Duration) {
		h.svc.mu.Lock()
		for i := range h.svc.calls.fates["insider"] {
			h.svc.calls.fates["insider"][i].at = time.Now().Add(-by)
		}
		h.svc.mu.Unlock()
	}

	age(time.Hour)
	if got := h.svc.VoiceSelf("insider", appPhone, "phone-1").Owner; got != models.VoiceOwnerOther {
		t.Fatalf("an hour later the phone is told owner %q, want other", got)
	}

	age(callFateMemory)
	h.svc.mu.Lock()
	h.svc.calls.prune(time.Now())
	_, kept := h.svc.calls.fates["insider"]
	h.svc.mu.Unlock()
	if kept {
		t.Fatalf("fates older than %s were kept", callFateMemory)
	}
}

// The app that lost the call joining again is a new call, with a new join id.
func TestOwnership_AnAppWhoseCallWasTakenOverCanJoinAgain(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "phone-1")
	h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "pc-1")

	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "phone-2")

	if got := h.owner("insider", appPhone); got != models.VoiceOwnerThis {
		t.Fatalf("the phone joining again left owner %q, want this", got)
	}
}

func TestOwnership_FatesKeptPerUserAreBounded(t *testing.T) {
	h := newAudienceHarness(t)
	for i := 0; i < maxCallFates+5; i++ {
		h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, fmt.Sprintf("phone-%d", i))
		h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, fmt.Sprintf("pc-%d", i))
	}

	h.svc.mu.Lock()
	n := len(h.svc.calls.fates["insider"])
	h.svc.mu.Unlock()
	if n > maxCallFates {
		t.Fatalf("%d fates kept, want at most %d", n, maxCallFates)
	}
}

// ─── A call joined by a client before ownership ───
//
// An old phone's call has no owner. Read as "this" by a new app, it led the PC to follow the old
// phone into its channel and connect a second time under the same identity — a ping-pong main did not
// have across channels.

func TestOwnership_ACallOfAClientBeforeOwnershipIsNoNamedAppsCall(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("insider", openCh) // the old phone

	if got := h.svc.VoiceSelf("insider", appPC, "pc-1"); got.Owner != models.VoiceOwnerOther {
		t.Fatalf("a new app asking is told %+v, want owner other", got)
	}
	if got := h.svc.VoiceSelf("insider", "", ""); got.Owner != models.VoiceOwnerThis {
		t.Fatalf("an old client asking is told %+v, want owner this, as before", got)
	}
}

func TestOwnership_AnOldClientJoiningElsewhereTellsTheNewAppItLostTheCall(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "pc-1")
	h.log.reset()

	h.join("insider", hiddenCh) // the old phone, no app

	if got := replacedTo(h, "insider", appPC); len(got) != 1 || got[0].ChannelID != openCh {
		t.Fatalf("the PC was told %+v, want one voice_replaced for %s", got, openCh)
	}
	h.log.reset()
	h.joinAs("insider", openCh, appPC, ws.VoiceIntentReassert, "pc-1")
	if st := h.svc.GetUserVoiceState("insider"); st == nil || st.ChannelID != hiddenCh {
		t.Fatalf("the PC's re-assert moved the call: %+v", st)
	}
	if n := countOp(h.log.toApp("insider", appPC), ws.OpVoiceForceMove); n != 0 {
		t.Fatalf("the PC was sent into the old phone's channel %d times", n)
	}
}

// ─── A leave names its call's join ───

// The websocket copy of a leave died in a half-open socket and the HTTP copy was slow; meanwhile the
// user joined the same channel again. The late leave must not end the new call.
func TestOwnership_ALateLeaveDoesNotEndTheNextCallInTheSameChannel(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "j1")
	h.svc.mu.Lock()
	delete(h.svc.states, "insider") // the first leave's effect, without recording its id
	h.svc.mu.Unlock()
	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "j2")

	if h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPhone, ChannelID: openCh, LeaveID: "late", JoinID: "j1"}) {
		t.Fatal("a late leave of the first call ended the second")
	}
	if h.owner("insider", appPhone) != models.VoiceOwnerThis {
		t.Fatal("the second call is gone")
	}
}

// The admin moved the call before the app heard of it, and the user pressed leave: the leave names
// the old channel but the call it means, which is still theirs.
func TestOwnership_ALeaveEndsItsCallWhereverAMoveTookIt(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("wanderer", openCh, appPhone, ws.VoiceIntentJoin, "j1")
	if err := h.svc.MoveUser(context.Background(), "admin", "wanderer", hiddenCh); err != nil {
		t.Fatal(err)
	}

	if !h.svc.LeaveVoice(ws.VoiceLeave{UserID: "wanderer", App: appPhone, ChannelID: openCh, LeaveID: "l1", JoinID: "j1"}) {
		t.Fatal("the leave of the moved call was ignored; the user stays in voice")
	}
}

func TestOwnership_ALateLeaveKeepsTheNextJoinWaiting(t *testing.T) {
	h := newAudienceHarness(t)
	h.svc.mu.Lock()
	h.svc.joinAttempts["insider"] = joinAttempt{gen: 1, channelID: openCh, app: appPhone, joinID: "j2"}
	h.svc.mu.Unlock()

	h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPhone, ChannelID: openCh, LeaveID: "late", JoinID: "j1"})

	h.svc.mu.Lock()
	_, kept := h.svc.joinAttempts["insider"]
	h.svc.mu.Unlock()
	if !kept {
		t.Fatal("a late leave of an earlier call cancelled the join waiting now")
	}
}

// The old phone's call has no join id: a new app's re-assert never names it, so it is that app's lost
// join — applied, not answered with a move into the old phone's channel.
func TestOwnership_ALostJoinOverAnOldClientsCallIsApplied(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("insider", hiddenCh) // the old phone
	h.log.reset()

	h.joinAs("insider", openCh, appPC, ws.VoiceIntentReassert, "pc-1")

	if st := h.svc.GetUserVoiceState("insider"); st == nil || st.ChannelID != openCh || st.OwnerApp != appPC {
		t.Fatalf("the PC's join was not applied: %+v", st)
	}
	if n := countOp(h.log.toApp("insider", appPC), ws.OpVoiceForceMove); n != 0 {
		t.Fatalf("the PC was sent into the old phone's channel %d times", n)
	}
}

// ─── A join is judged by its join id ───

func joinedTo(h *audienceHarness, userID, app string) []ws.VoiceJoinedData {
	var out []ws.VoiceJoinedData
	for _, e := range h.log.toApp(userID, app) {
		if e.Op == ws.OpVoiceJoined {
			out = append(out, e.Data.(ws.VoiceJoinedData))
		}
	}
	return out
}

// The app re-sends a join until the server says it applied it: a join sent into a dead socket never
// arrived, and re-sent as a re-assert it was refused while another device held the call.
func TestOwnership_AnAppliedJoinIsAcknowledgedToItsApp(t *testing.T) {
	cases := map[string]func(h *audienceHarness){
		"a new call": func(h *audienceHarness) { h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "pc-1") },
		"a takeover": func(h *audienceHarness) {
			h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "phone-1")
			h.log.reset()
			h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "pc-1")
		},
		"a re-registration": func(h *audienceHarness) {
			h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "pc-1")
			h.log.reset()
			h.joinAs("insider", openCh, appPC, ws.VoiceIntentReassert, "pc-1")
		},
	}
	for name, run := range cases {
		h := newAudienceHarness(t)
		run(h)
		if got := joinedTo(h, "insider", appPC); len(got) != 1 || got[0] != (ws.VoiceJoinedData{ChannelID: openCh, JoinID: "pc-1"}) {
			t.Errorf("%s: the PC was told %+v, want one ack of pc-1", name, got)
		}
	}
}

func TestOwnership_ARefusedJoinIsNotAcknowledged(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "phone-1")
	h.log.reset()

	h.joinAs("insider", openCh, appPC, ws.VoiceIntentReassert, "pc-1")

	if got := joinedTo(h, "insider", appPC); len(got) != 0 {
		t.Fatalf("a refused re-assert was acknowledged: %+v", got)
	}
}

// The PC's click went into a dead socket while the phone held the call; the PC re-sends it as the join
// it was. Re-sent as a re-assert, it was refused and the PC's new call closed — the opposite of the click.
func TestOwnership_AJoinLostWhileAnotherAppHeldTheCallIsApplied(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "phone-1")
	h.log.reset()

	h.joinAs("insider", hiddenCh, appPC, ws.VoiceIntentJoin, "pc-1")

	if st := h.svc.GetUserVoiceState("insider"); st == nil || st.OwnerApp != appPC || st.ChannelID != hiddenCh {
		t.Fatalf("the PC's join was not applied: %+v", st)
	}
	if got := replacedTo(h, "insider", appPhone); len(got) != 1 {
		t.Fatalf("the phone was told it lost the call %d times, want 1", len(got))
	}
}

// A join naming a call the server already applied is not a new click, whatever its intent: an app
// re-sending a join whose acknowledgement it missed must not undo a move, a kick or a takeover.
func TestOwnership_AJoinNamingAKnownCallIsAnsweredAsARe_assert(t *testing.T) {
	t.Run("moved", func(t *testing.T) {
		h := newAudienceHarness(t)
		h.joinAs("wanderer", openCh, appPhone, ws.VoiceIntentJoin, "j1")
		if err := h.svc.MoveUser(context.Background(), "admin", "wanderer", hiddenCh); err != nil {
			t.Fatal(err)
		}
		h.log.reset()

		h.joinAs("wanderer", openCh, appPhone, ws.VoiceIntentJoin, "j1")

		if st := h.svc.GetUserVoiceState("wanderer"); st == nil || st.ChannelID != hiddenCh {
			t.Fatalf("the re-sent join undid the move: %+v", st)
		}
		if n := countOp(h.log.toApp("wanderer", appPhone), ws.OpVoiceForceMove); n != 1 {
			t.Fatalf("the app was sent %d moves, want 1", n)
		}
	})
	t.Run("kicked", func(t *testing.T) {
		h := newAudienceHarness(t)
		h.joinAs("member", openCh, appPhone, ws.VoiceIntentJoin, "j1")
		if err := h.svc.AdminDisconnectUser(context.Background(), "admin", "member"); err != nil {
			t.Fatal(err)
		}

		h.joinAs("member", openCh, appPhone, ws.VoiceIntentJoin, "j1")

		if st := h.svc.GetUserVoiceState("member"); st != nil {
			t.Fatalf("the re-sent join undid the kick: %+v", st)
		}
	})
	t.Run("taken over", func(t *testing.T) {
		h := newAudienceHarness(t)
		h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "phone-1")
		h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "pc-1")

		h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "phone-1")

		if got := h.owner("insider", appPC); got != models.VoiceOwnerThis {
			t.Fatalf("the phone's re-sent join took the call back (PC sees %q)", got)
		}
	})
}

// ─── A reloaded page recovers its call under its join id ───

func TestOwnership_AReloadedPageRecoversItsOwnCall(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, "page-1", ws.VoiceIntentJoin, "j1")

	h.joinAs("insider", openCh, "page-2", ws.VoiceIntentJoin, "j1")

	if got := h.owner("insider", "page-2"); got != models.VoiceOwnerThis {
		t.Fatalf("the reloaded page sees owner %q, want this", got)
	}
	h.log.reset()
	h.joinAs("insider", openCh, "page-2", ws.VoiceIntentReassert, "j1")
	if got := replacedTo(h, "insider", "page-2"); len(got) != 0 {
		t.Fatalf("the reloaded page's re-assert of its own call was refused: %+v", got)
	}
	h.svc.mu.Lock()
	_, marked := h.svc.calls.fate("insider", "j1", time.Now())
	h.svc.mu.Unlock()
	if marked {
		t.Fatal("the reload recorded its own live call as taken over")
	}
	// The same call continues: its end later is a leave, not "taken over".
	h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: "page-2", ChannelID: openCh, LeaveID: "l1", JoinID: "j1"})
	if got := h.svc.VoiceSelf("insider", "page-2", "j1"); got.Owner != models.VoiceOwnerNone || got.Ended != models.VoiceEndLeft {
		t.Fatalf("after the reloaded page left, self = %+v, want none, left", got)
	}
}

// The tab slept while the phone took the call, missed voice_replaced, and was reloaded with its mark.
func TestOwnership_AReloadedPageDoesNotTakeACallAnotherDeviceTook(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, "page-1", ws.VoiceIntentJoin, "j1")
	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "phone-1")
	h.log.reset()

	h.joinAs("insider", openCh, "page-2", ws.VoiceIntentJoin, "j1")

	if got := h.owner("insider", appPhone); got != models.VoiceOwnerThis {
		t.Fatalf("the reloaded page took the phone's call (phone sees %q)", got)
	}
	if got := replacedTo(h, "insider", "page-2"); len(got) != 1 {
		t.Fatalf("the reloaded page was told %d times it lost the call, want 1", len(got))
	}
}

// ─── A join waiting in the background ───

func TestOwnership_AnotherAppsRe_assertKeepsThisAppsDeferredJoin(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "phone-1")
	h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "pc-1")
	h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPC, ChannelID: openCh, LeaveID: "l1", JoinID: "pc-1"})
	h.svc.mu.Lock()
	h.svc.joinAttempts["insider"] = joinAttempt{gen: 1, channelID: openCh, app: appPC, joinID: "pc-2"}
	h.svc.mu.Unlock()

	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentReassert, "phone-1") // the phone's stale re-assert

	h.svc.mu.Lock()
	_, kept := h.svc.joinAttempts["insider"]
	h.svc.mu.Unlock()
	if !kept {
		t.Fatal("the phone's stale re-assert cancelled the PC's waiting join")
	}
}

// A reloaded page recovers its call under the same join id; the call is later reaped (the laptop slept
// past the grace). It was recorded as taken over: /voice/self said "another device", the re-assert was
// refused and the user lost the call main would have set up again.
func TestOwnership_ARecoveredCallReapedLaterIsSetUpAgain(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, "page-1", ws.VoiceIntentJoin, "j1")
	h.joinAs("insider", openCh, "page-2", ws.VoiceIntentJoin, "j1") // the reload's recovery
	h.svc.mu.Lock()
	h.svc.removeVoiceStateLocked(h.svc.states["insider"], models.VoiceEndReaped) // as the orphan sweep does
	h.svc.mu.Unlock()
	h.log.reset()

	if got := h.svc.VoiceSelf("insider", "page-2", "j1"); got.Owner != models.VoiceOwnerNone || got.Ended != models.VoiceEndReaped {
		t.Fatalf("self = %+v, want none, reaped", got)
	}
	h.joinAs("insider", openCh, "page-2", ws.VoiceIntentReassert, "j1")
	if got := replacedTo(h, "insider", "page-2"); len(got) != 0 {
		t.Fatalf("the re-assert was refused as taken over: %+v", got)
	}
	if got := h.owner("insider", "page-2"); got != models.VoiceOwnerThis {
		t.Fatalf("the call was not set up again (owner %q)", got)
	}
}

// The recovery raced an admin's move: the page follows the move under the same join id, which takes the
// call over in place from the page it replaced — again the same call, not a takeover.
func TestOwnership_ARecoveryFollowingAMoveKeepsItsCallItsOwn(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("wanderer", openCh, "page-1", ws.VoiceIntentJoin, "j1")
	if err := h.svc.MoveUser(context.Background(), "admin", "wanderer", hiddenCh); err != nil {
		t.Fatal(err)
	}
	h.joinAs("wanderer", openCh, "page-2", ws.VoiceIntentJoin, "j1")   // the recovery, answered with a move
	h.joinAs("wanderer", hiddenCh, "page-2", ws.VoiceIntentJoin, "j1") // the move followed
	h.svc.mu.Lock()
	h.svc.removeVoiceStateLocked(h.svc.states["wanderer"], models.VoiceEndReaped)
	h.svc.mu.Unlock()

	if got := h.svc.VoiceSelf("wanderer", "page-2", "j1"); got.Owner != models.VoiceOwnerNone || got.Ended != models.VoiceEndReaped {
		t.Fatalf("self = %+v, want none, reaped", got)
	}
}

func TestCameraPresenceFollowsOnlyTheCurrentChannelJoin(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "one")
	report := func(app, channel, join string, on bool) {
		t.Helper()
		if err := h.svc.UpdateStateFrom("insider", app, ws.VoiceStateUpdateRequestData{
			ChannelID: channel, JoinID: join, IsCameraOn: &on,
		}); err != nil {
			t.Fatal(err)
		}
	}
	h.log.reset()
	report(appPC, openCh, "one", true)
	report(appPC, openCh, "one", true)
	report(appPhone, openCh, "one", false)
	report("", openCh, "one", false)
	report(appPC, "old", "one", false)
	report(appPC, openCh, "old", false)
	if !h.svc.GetUserVoiceState("insider").IsCameraOn {
		t.Fatal("stale report cleared the current camera")
	}
	events := h.log.to("member")
	if len(events) != 1 || !events[0].Data.(ws.VoiceStateUpdateBroadcast).IsCameraOn {
		t.Fatalf("expected a single camera update, got %v", events)
	}
	report(appPC, openCh, "one", false)
	if h.svc.GetUserVoiceState("insider").IsCameraOn {
		t.Fatal("camera stayed on")
	}
	report(appPC, openCh, "one", true)
	h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "two")
	if h.svc.GetUserVoiceState("insider").IsCameraOn {
		t.Fatal("camera followed a takeover")
	}
}

func TestOwnership_ForceDisconnectNamesTheRemovedCall(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("member", openCh, appPhone, ws.VoiceIntentJoin, "first")
	if err := h.svc.AdminDisconnectUser(context.Background(), "admin", "member"); err != nil {
		t.Fatal(err)
	}
	for _, e := range h.log.toApp("member", appPhone) {
		if e.Op == ws.OpVoiceForceDisconnect {
			if d, ok := e.Data.(ws.VoiceDisconnectData); ok && d.JoinID == "first" {
				return
			}
		}
	}
	t.Fatal("no scoped disconnect")
}
