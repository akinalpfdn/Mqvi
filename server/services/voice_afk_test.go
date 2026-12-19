package services

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"
)

type afkPolicy func() (int, error)

func (p afkPolicy) GetByID(_ context.Context, id string) (*models.Server, error) {
	minutes, err := p()
	return &models.Server{ID: id, AFKTimeoutMinutes: minutes}, err
}

func afkCall(t *testing.T) *audienceHarness {
	h := newAudienceHarness(t)
	t.Cleanup(h.svc.Stop)
	h.svc.afkTimeoutGetter = afkPolicy(func() (int, error) { return 60, nil })
	h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "j1")
	return h
}

func (h *audienceHarness) reapIdleCall() {
	h.svc.mu.Lock()
	defer h.svc.mu.Unlock()
	h.svc.removeVoiceStateLocked(h.svc.states["insider"], models.VoiceEndReaped)
}

func TestAFK_ReconnectDoesNotRestartTheHour(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := afkCall(t)
		time.Sleep(20 * time.Minute)
		h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "j1") // lost acknowledgement
		time.Sleep(20 * time.Minute)
		h.joinAs("insider", openCh, appPC, ws.VoiceIntentReassert, "j1")
		time.Sleep(19 * time.Minute)
		h.joinAs("insider", openCh, "reloaded", ws.VoiceIntentJoin, "j1")
		h.svc.sweepAFKUsers()
		if !stillInVoice(h.svc, "insider") {
			t.Fatal("lost the call before the AFK timeout")
		}
		time.Sleep(time.Minute)
		h.svc.sweepAFKUsers()
		if stillInVoice(h.svc, "insider") {
			t.Fatal("reconnects kept a silent user in the channel for an hour")
		}
	})
}

func TestAFK_ReapedCallKeepsItsClockAcrossRepeatedRecovery(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := afkCall(t)
		for range 2 {
			time.Sleep(20 * time.Minute)
			h.reapIdleCall()
			time.Sleep(time.Minute)
			if got := h.svc.VoiceSelf("insider", appPC, "j1").Ended; got != models.VoiceEndReaped {
				t.Fatalf("transient drop reported as %q", got)
			}
			h.joinAs("insider", openCh, appPC, ws.VoiceIntentReassert, "j1")
			if !stillInVoice(h.svc, "insider") {
				t.Fatal("short outage prevented recovery")
			}
		}
		time.Sleep(18 * time.Minute)
		h.svc.sweepAFKUsers()
		if stillInVoice(h.svc, "insider") {
			t.Fatal("repeated recovery bypassed the AFK timeout")
		}
	})
}

func TestAFK_WakingAfterFourHoursNeedsANewJoin(t *testing.T) {
	for _, path := range []string{"self", "reassert", "lost_ack"} {
		t.Run(path, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				h := afkCall(t)
				time.Sleep(time.Minute)
				h.reapIdleCall()
				time.Sleep(4 * time.Hour)
				if path == "self" {
					if end := h.svc.VoiceSelf("insider", appPC, "j1").Ended; end != models.VoiceEndRemoved {
						t.Fatalf("self still allows recovery: %s", end)
					}
				}
				intent := ws.VoiceIntentReassert
				if path == "lost_ack" {
					intent = ws.VoiceIntentJoin
				}
				h.log.reset()
				h.joinAs("insider", openCh, appPC, intent, "j1")
				if stillInVoice(h.svc, "insider") || countOp(h.log.toApp("insider", appPC), ws.OpVoiceForceDisconnect) != 1 {
					t.Fatal("old call silently rejoined after sleep")
				}
				h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "j2")
				if !stillInVoice(h.svc, "insider") {
					t.Fatal("fresh manual join refused")
				}
			})
		})
	}
}

func TestAFK_RecheckAfterPolicyRead(t *testing.T) {
	for _, change := range []string{"ping", "stream", "new_join", "takeover"} {
		t.Run(change, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				h := afkCall(t)
				time.Sleep(time.Hour)
				h.svc.afkTimeoutGetter = afkGetterFunc(func() {
					switch change {
					case "ping":
						h.svc.UpdateActivity("insider", appPC)
					case "stream":
						on := true
						if err := h.svc.UpdateStateFrom("insider", appPC, ws.VoiceStateUpdateRequestData{IsStreaming: &on}); err != nil {
							t.Fatal(err)
						}
					case "new_join":
						h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "j2")
					case "takeover":
						h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "j2")
					}
				})
				h.svc.sweepAFKUsers()
				if !stillInVoice(h.svc, "insider") || countOp(h.log.to("insider"), ws.OpVoiceAFKKick) != 0 {
					t.Fatal("kicked on a stale snapshot")
				}
			})
		})
	}
}

func TestAFK_RecoverWhenTimeoutIsDisabledOrUnknown(t *testing.T) {
	for _, err := range []error{nil, errors.New("policy unavailable")} {
		synctest.Test(t, func(t *testing.T) {
			h := afkCall(t)
			h.svc.afkTimeoutGetter = afkPolicy(func() (int, error) { return 0, err })
			h.reapIdleCall()
			time.Sleep(4 * time.Hour)
			h.joinAs("insider", openCh, appPC, ws.VoiceIntentReassert, "j1")
			h.svc.sweepAFKUsers()
			if !stillInVoice(h.svc, "insider") {
				t.Fatalf("lost the call without an enabled AFK policy: %v", err)
			}
		})
	}
}

func TestAFK_OnlyTheCurrentAppCanKeepTheCallAlive(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := afkCall(t)
		time.Sleep(59 * time.Minute)
		h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "j2")
		time.Sleep(59 * time.Minute)
		h.svc.sweepAFKUsers()
		if !stillInVoice(h.svc, "insider") {
			t.Fatal("a new call inherited the previous device's idle time")
		}
		h.svc.UpdateActivity("insider", appPC)
		time.Sleep(time.Minute)
		h.svc.sweepAFKUsers()
		if stillInVoice(h.svc, "insider") {
			t.Fatal("activity from the old device prolonged the new call")
		}
	})
}

func TestAFK_ActiveCallSurvivesShortNetworkLossNearSweep(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := afkCall(t)
		for range 130 {
			time.Sleep(30 * time.Second)
			h.svc.UpdateActivity("insider", appPC)
			h.svc.sweepAFKUsers()
		}
		h.reapIdleCall()
		time.Sleep(45 * time.Second)
		h.joinAs("insider", openCh, appPC, ws.VoiceIntentReassert, "j1")
		h.svc.sweepAFKUsers()
		if !stillInVoice(h.svc, "insider") || countOp(h.log.to("insider"), ws.OpVoiceAFKKick) != 0 {
			t.Fatal("an active user was disconnected during recovery")
		}
	})
}

func TestAFK_LatePolicyReadCannotEndAReplacementCall(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := afkCall(t)
		h.reapIdleCall()
		time.Sleep(4 * time.Hour)
		h.svc.afkTimeoutGetter = afkPolicy(func() (int, error) {
			h.joinAs("insider", openCh, appPhone, ws.VoiceIntentJoin, "j2")
			return 60, nil
		})
		h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "j1")
		if got := h.svc.GetUserVoiceState("insider"); got == nil || got.OwnerApp != appPhone || got.JoinID != "j2" {
			t.Fatalf("pending recovery disturbed the new call: %+v", got)
		}
		h.svc.LeaveVoice("insider", appPhone, openCh, "leave2", "j2")
		h.joinAs("insider", openCh, appPC, ws.VoiceIntentReassert, "j1")
		if stillInVoice(h.svc, "insider") {
			t.Fatal("replaced call came back when the new one ended")
		}
	})
}

func TestAFK_LateRetryCannotReplaceAFreshJoin(t *testing.T) {
	for _, app := range []string{appPC, appPhone} {
		t.Run(app, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				h := afkCall(t)
				h.reapIdleCall()
				time.Sleep(4 * time.Hour)
				h.svc.VoiceSelf("insider", appPC, "j1")
				h.joinAs("insider", openCh, app, ws.VoiceIntentJoin, "j2")
				h.log.reset()
				h.joinAs("insider", openCh, appPC, ws.VoiceIntentJoin, "j1")
				st := h.svc.GetUserVoiceState("insider")
				if st == nil || st.JoinID != "j2" || st.OwnerApp != app || len(h.log.toApp("insider", app)) != 0 {
					t.Fatalf("a late retry interfered with the new call: %+v", st)
				}
			})
		})
	}
}
