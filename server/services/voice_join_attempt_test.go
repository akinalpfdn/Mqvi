package services

import (
	"errors"
	"testing"
	"testing/synctest"
	"time"

	"github.com/akinalp/mqvi/ws"
)

func TestJoinAttempt_TakeoverAndOwnerRefresh(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := newAudienceHarness(t)
		t.Cleanup(h.svc.Stop)
		h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "pc")
		h.log.reset()
		reads := &channelReads{broken: true}
		h.svc.channelGetter = reads
		h.svc.joinRetryDelays = []time.Duration{time.Second}
		phone := ws.VoiceJoin{UserID: "insider", ChannelID: openCh, App: appPhone, JoinID: "phone", Intent: ws.VoiceIntentJoin}
		if err := h.svc.JoinVoice(phone); !errors.Is(err, ErrVoiceJoinDeferred) {
			t.Fatal(err)
		}
		on := true
		if err := h.svc.UpdateStateFrom("insider", appPhone, ws.VoiceStateUpdateRequestData{IsMuted: &on, IsDeafened: &on}); err != nil {
			t.Fatal(err)
		}
		if err := h.svc.JoinVoice(ws.VoiceJoin{UserID: "insider", ChannelID: openCh, App: appPC, JoinID: "pc", Intent: ws.VoiceIntentReassert, IsMuted: true}); err != nil {
			t.Fatal(err)
		}
		if st := h.svc.GetUserVoiceState("insider"); st == nil || !st.IsMuted || st.IsDeafened || countOp(h.log.toApp("insider", appPC), ws.OpVoiceJoined) != 1 {
			t.Errorf("live owner was not refreshed independently: %+v", st)
		}
		reads.set(false)
		time.Sleep(2 * time.Second)
		if st := h.svc.GetUserVoiceState("insider"); st == nil || st.OwnerApp != appPhone || !st.IsMuted || !st.IsDeafened {
			t.Fatalf("takeover lost the phone's latest flags: %+v", st)
		}
	})
}

func TestJoinAttempt_InterruptedDuringRead(t *testing.T) {
	for _, by := range []string{"dm", "other", "same", "leave"} {
		t.Run(by, func(t *testing.T) {
			h := newAudienceHarness(t)
			reads := &channelReads{}
			h.svc.channelGetter = reads
			want := ws.OpVoiceReplaced
			reads.during = func() {
				reads.during = nil
				switch by {
				case "dm":
					want = ws.OpVoiceForceDisconnect
					h.svc.BeginDMCall("dm", "insider", "member")
					h.svc.EndDMCall("dm", "insider", "member")
				case "other":
					h.joinAs("insider", hiddenCh, appPhone, ws.VoiceIntentJoin, "next")
				case "same":
					want = ""
					h.joinAs("insider", hiddenCh, appPC, ws.VoiceIntentJoin, "next")
				case "leave":
					want = ""
					h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider", App: appPC, ChannelID: openCh, LeaveID: "leave", JoinID: "first"})
				}
			}
			h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "first")
			for _, app := range []string{appPC, appPhone, ""} {
				for _, op := range []string{ws.OpVoiceReplaced, ws.OpVoiceForceDisconnect} {
					n := 0
					if app == appPC && op == want {
						n = 1
					}
					if got := countOp(h.log.toApp("insider", app), op); got != n {
						t.Errorf("app=%q %s count=%d want=%d", app, op, got, n)
					}
				}
			}
			if st := h.svc.GetUserVoiceState("insider"); st != nil && st.JoinID == "first" {
				t.Fatal("canceled join landed")
			}
		})
	}
}

func TestJoinAttempt_LegacyOwnerDoesNotSwallowStaleNamedJoin(t *testing.T) {
	h := newAudienceHarness(t)
	h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "old")
	h.join("insider", hiddenCh)
	h.log.reset()
	h.joinAs("insider", openCh, appPC, ws.VoiceIntentReassert, "old")
	if len(replacedTo(h, "insider", appPC)) != 1 || len(replacedTo(h, "insider", "")) != 0 {
		t.Fatal("only the stale named app should be told")
	}
}

func TestJoinAttempt_RetryPreservesMintedTokenUntilOriginalDeadline(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := newDeferralHarness(t, nil)
		t.Cleanup(h.svc.Stop)
		h.channels.set(true)
		h.svc.joinRetryDelays = []time.Duration{time.Second, time.Second}
		if err := join(h.svc, "u1", "vc"); !errors.Is(err, ErrVoiceJoinDeferred) {
			t.Fatal(err)
		}
		token := &joinToken{}
		h.svc.markPendingJoin("vc", "u1", true, token)
		before := h.svc.pendingJoins["vc"]["u1"]
		time.Sleep(1500 * time.Millisecond)
		synctest.Wait()
		if after := h.svc.pendingJoins["vc"]["u1"]; after != before {
			t.Fatalf("retry changed the minted token: %+v", after)
		}
		h.svc.LeaveVoice(ws.VoiceLeave{UserID: "u1", ChannelID: "vc", LeaveID: "l"})
		if !h.svc.movedJoinPendingLocked("vc", "u1") {
			t.Fatal("cancel erased move token")
		}
		time.Sleep(pendingJoinTTL)
		if h.svc.movedJoinPendingLocked("vc", "u1") {
			t.Fatal("expired move token was extended")
		}
	})
}

func TestJoinAttempt_DMRemovesOnlyInterruptedConnection(t *testing.T) {
	sfu := newRemovalSFU(t, "u1", "u1_ss")
	s, _ := sweepHarness(t, sfu.srv.URL)
	t.Cleanup(s.Stop)
	bindChannel(s, "ch1")
	s.markPendingJoin("ch1", "u1", false, &joinToken{serverID: "srv1"})
	s.BeginDMCall("dm", "u1", "u2")
	waitFor(t, "pending participant and share removed", func() bool { return len(sfu.removedIDs()) >= 2 })
	if ids := sfu.removedIDs(); len(ids) != 2 || ids[0] != "u1" || ids[1] != "u1_ss" {
		t.Fatalf("wrong participants removed: %v", ids)
	}
	s.EndDMCall("dm", "u1", "u2")
	s.markPendingJoin("ch1", "u1", false, &joinToken{serverID: "srv1"})
	s.removeParticipantForDM("srv1", "ch1", "u1", "lk1")
	if ids := sfu.removedIDs(); len(ids) != 2 {
		t.Fatalf("delayed cleanup hit the new join: %v", ids)
	}
}

func TestJoinAttempt_LegacyReplyStaysOnRequestingSocket(t *testing.T) {
	h := newAudienceHarness(t)
	h.svc.channelGetter = &channelReads{during: func() { h.svc.BeginDMCall("dm", "insider", "member") }}
	var replies []ws.Event
	err := h.svc.JoinVoice(ws.VoiceJoin{UserID: "insider", ChannelID: openCh, Reply: func(e ws.Event) { replies = append(replies, e) }})
	if err != nil || countOp(replies, ws.OpVoiceForceDisconnect) != 1 || countOp(h.log.toApp("insider", ""), ws.OpVoiceForceDisconnect) != 0 {
		t.Fatalf("legacy socket replies=%v err=%v", replies, err)
	}
}

func TestJoinAttempt_FinalReadFailureTargetsOnlyWaitingApp(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := newAudienceHarness(t)
		t.Cleanup(h.svc.Stop)
		h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "pc")
		h.svc.channelGetter = &channelReads{broken: true}
		h.svc.joinRetryDelays = []time.Duration{time.Second}
		err := h.svc.JoinVoice(ws.VoiceJoin{UserID: "insider", ChannelID: hiddenCh, App: appPhone, JoinID: "phone", Intent: ws.VoiceIntentJoin})
		if !errors.Is(err, ErrVoiceJoinDeferred) {
			t.Fatal(err)
		}
		time.Sleep(2 * time.Second)
		synctest.Wait()
		events := h.log.toApp("insider", appPhone)
		if len(events) != 1 || events[0].Op != ws.OpVoiceForceDisconnect || events[0].Data != (ws.VoiceDisconnectData{JoinID: "phone"}) {
			t.Fatalf("unexpected refusal: %+v", events)
		}
		if countOp(h.log.toApp("insider", appPC), ws.OpVoiceForceDisconnect) > 0 || h.owner("insider", appPC) != "this" {
			t.Fatal("refusal displaced the live owner")
		}
	})
}

func TestJoinAttempt_ReconnectingOwnerBeforeFailedTakeover(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := newAudienceHarness(t)
		t.Cleanup(h.svc.Stop)
		h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "pc")
		h.log.reset()
		h.svc.channelGetter = &channelReads{broken: true}
		h.svc.joinRetryDelays = []time.Duration{time.Second}
		for _, j := range []ws.VoiceJoin{
			{UserID: "insider", ChannelID: openCh, App: appPC, JoinID: "pc", Intent: ws.VoiceIntentReassert, IsMuted: true},
			{UserID: "insider", ChannelID: hiddenCh, App: appPhone, JoinID: "phone", Intent: ws.VoiceIntentJoin},
		} {
			if err := h.svc.JoinVoice(j); !errors.Is(err, ErrVoiceJoinDeferred) {
				t.Fatal(err)
			}
		}
		time.Sleep(2 * time.Second)
		synctest.Wait()
		if st := h.svc.GetUserVoiceState("insider"); st == nil || st.OwnerApp != appPC || !st.IsMuted || countOp(h.log.toApp("insider", appPC), ws.OpVoiceJoined) != 1 {
			t.Fatalf("failed takeover lost the owner's refresh: %+v", st)
		}
	})
}
