package services

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"
)

// A removal is decided when a call leaves a channel and reaches LiveKit later: behind lookups, a slow
// LiveKit, or the rest of a sweep. By then the user may be back, under the same identity, and the removal
// took them out of the channel they had returned to (random courier test, 2026-12-23).

func leaveVoice(t *testing.T, svc *voiceService) {
	t.Helper()
	svc.mu.Lock()
	defer svc.mu.Unlock()
	svc.removeVoiceStateLocked(svc.states["moved"], models.VoiceEndLeft)
}

func requestToken(t *testing.T, svc *voiceService, channelID string) {
	t.Helper()
	if _, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", channelID); err != nil {
		t.Errorf("token for %s: %v", channelID, err)
	}
}

func TestLateRemoval_ShouldSpareOnlyAUserWhoIsBack(t *testing.T) {
	removals := map[string]func(*voiceService){
		"leave, kick, switch or sweep": func(svc *voiceService) {
			svc.removeParticipantFromLiveKit("srv1", "ch-a", "moved", "")
		},
		"move courier": func(svc *voiceService) {
			svc.courierRemove(context.Background(), courierRoom{serverID: "srv1", channelID: "ch-a"}, "moved")
		},
	}
	tests := []struct {
		name      string
		meanwhile func(*testing.T, *voiceService)
		kept      bool
	}{
		{"back in the channel", func(*testing.T, *voiceService) {}, true},
		{"on the way back with a new token", func(t *testing.T, svc *voiceService) {
			leaveVoice(t, svc)
			requestToken(t, svc, "ch-a")
		}, true},
		{"out of voice", leaveVoice, false},
		{"out of voice, holding only a token from before", func(t *testing.T, svc *voiceService) {
			requestToken(t, svc, "ch-a")
			leaveVoice(t, svc)
		}, false},
		{"in another channel", func(t *testing.T, svc *voiceService) {
			svc.mu.Lock()
			defer svc.mu.Unlock()
			svc.states["moved"].ChannelID = "ch-b"
		}, false},
	}
	for name, remove := range removals {
		for _, tc := range tests {
			t.Run(name+"/"+tc.name, func(t *testing.T) {
				sfu := newHandoverSFU(t)
				svc := moveSvc(t, sfu)
				tc.meanwhile(t, svc)

				remove(svc)

				if kept := sfu.isIn("ch-a", "moved"); kept != tc.kept {
					t.Fatalf("still in the room: %v, want %v", kept, tc.kept)
				}
			})
		}
	}
}

func TestLateRemoval_ShouldSpareTheShareTheNewAppStarted(t *testing.T) {
	for name, streaming := range map[string]bool{"the old app's share": false, "a share started since": true} {
		t.Run(name, func(t *testing.T) {
			sfu := newHandoverSFU(t)
			svc := moveSvc(t, sfu)
			sfu.moveEngine("moved_ss", "", fixedRoomName("srv1", "ch-a"))
			svc.mu.Lock()
			svc.states["moved"].IsStreaming = streaming
			svc.mu.Unlock()

			svc.removeScreenShareFromLiveKit("srv1", "ch-a", "moved")

			if kept := sfu.isIn("ch-a", "moved_ss"); kept != streaming {
				t.Fatalf("share still in the room: %v, want %v", kept, streaming)
			}
		})
	}
}

// A removal already on its way to LiveKit cannot be called back: whoever returns connects after it.
func TestLateRemoval_ShouldNotReachTheConnectionOfAReturn(t *testing.T) {
	roomA, roomB := fixedRoomName("srv1", "ch-a"), fixedRoomName("srv1", "ch-b")
	tests := []struct {
		name     string
		identity string
		leave    func(*testing.T, *voiceService, *handoverSFU)
		back     func(*testing.T, *voiceService, *handoverSFU)
	}{
		{"left and joined again", "moved", func(t *testing.T, svc *voiceService, _ *handoverSFU) {
			if err := leaveWithoutApp(svc, "moved"); err != nil {
				t.Errorf("leave: %v", err)
			}
		}, func(t *testing.T, svc *voiceService, sfu *handoverSFU) {
			requestToken(t, svc, "ch-a")
			sfu.moveEngine("moved", "", roomA)
		}},
		{"switched channels and moved back", "moved", func(t *testing.T, svc *voiceService, sfu *handoverSFU) {
			sfu.moveEngine("moved", roomA, roomB)
			if err := joinWithoutApp(svc, "moved", "moved", "moved", "", "ch-b", false, false); err != nil {
				t.Errorf("join: %v", err)
			}
		}, func(t *testing.T, svc *voiceService, _ *handoverSFU) {
			move(t, svc, "ch-a")
		}},
		{"answered a DM call and came back", "moved", func(_ *testing.T, svc *voiceService, _ *handoverSFU) {
			svc.BeginDMCall("dm", "moved", "friend")
		}, func(t *testing.T, svc *voiceService, sfu *handoverSFU) {
			svc.EndDMCall("dm", "moved", "friend")
			requestToken(t, svc, "ch-a")
			sfu.moveEngine("moved", "", roomA)
		}},
		{"took the call over and shared from the new app", "moved_ss", func(t *testing.T, svc *voiceService, _ *handoverSFU) {
			svc.mu.Lock()
			svc.states["moved"].OwnerApp, svc.states["moved"].IsStreaming = "old", true
			svc.mu.Unlock()
			if err := svc.JoinVoice(ws.VoiceJoin{UserID: "moved", Username: "moved", ChannelID: "ch-a", App: "new", JoinID: "j", Intent: ws.VoiceIntentJoin}); err != nil {
				t.Errorf("take over: %v", err)
			}
		}, func(t *testing.T, svc *voiceService, sfu *handoverSFU) {
			if _, err := svc.GenerateScreenShareToken(context.Background(), "moved", "moved", "moved", "ch-a"); err != nil {
				t.Errorf("share token: %v", err)
			}
			sfu.moveEngine("moved_ss", "", roomA)
		}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			sfu := newHandoverSFU(t)
			svc := moveSvc(t, sfu)
			arrived, release := make(chan struct{}), make(chan struct{})
			var held atomic.Bool
			free := sync.OnceFunc(func() { close(release) })
			t.Cleanup(free)
			sfu.mu.Lock()
			sfu.holdRemoval = func() { // only the first: the one leaving sent
				if held.CompareAndSwap(false, true) {
					close(arrived)
					<-release
				}
			}
			sfu.mu.Unlock()

			tc.leave(t, svc, sfu)
			select {
			case <-arrived:
			case <-time.After(5 * time.Second):
				t.Fatal("nothing was removed from the channel left")
			}
			if tc.identity == "moved" { // the connection left behind; a switch's page has closed its own
				sfu.mu.Lock()
				delete(sfu.present[roomA], "moved")
				sfu.mu.Unlock()
			}
			back := make(chan struct{})
			go func() { defer close(back); tc.back(t, svc, sfu) }()
			time.Sleep(100 * time.Millisecond) // whoever does not wait is connected by now
			free()
			<-back

			waitFor(t, "the new connection", func() bool { return sfu.isIn("ch-a", tc.identity) })
			time.Sleep(100 * time.Millisecond)
			if !sfu.isIn("ch-a", tc.identity) {
				t.Fatal("the removal took the new connection")
			}
		})
	}
}

// Recorded with the departure itself: a sweep between the two would take the user for a token replay and
// move the whole channel to a new room.
func TestLateRemoval_ShouldBeKnownFromTheMomentACallTakesTheUserOut(t *testing.T) {
	svc := moveSvc(t, newHandoverSFU(t))

	svc.mu.Lock()
	svc.startDMDepartureLocked("srv1", "ch-a", "moved", "")
	known := svc.removals[removalKey{"moved", "ch-a"}] != nil
	svc.mu.Unlock()

	if !known {
		t.Fatal("the removal was not recorded with the departure")
	}
	waitFor(t, "the removal", func() bool { return !svc.removalUnderWay("moved", "ch-a") })
}

func TestAwaitRemovals_ShouldEndWithTheRemovalsAndNeverLaterThanTheLimit(t *testing.T) {
	tests := []struct {
		name string
		run  func(svc *voiceService, end func(), cancel context.CancelFunc)
		want time.Duration
	}{
		{"the removals ended", func(svc *voiceService, end func(), _ context.CancelFunc) {
			svc.mu.Lock()
			endSecond := svc.beginRemovalLocked("moved", "ch-a")
			svc.mu.Unlock()
			time.AfterFunc(time.Second, end)
			time.AfterFunc(2*time.Second, endSecond)
		}, 2 * time.Second},
		{"LiveKit answers nothing", func(*voiceService, func(), context.CancelFunc) {}, removalWait},
		{"the request was given up", func(_ *voiceService, _ func(), cancel context.CancelFunc) {
			time.AfterFunc(time.Second, cancel)
		}, time.Second},
		{"the service stopped", func(svc *voiceService, _ func(), _ context.CancelFunc) {
			time.AfterFunc(time.Second, svc.Stop)
		}, time.Second},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				h := newAudienceHarness(t)
				t.Cleanup(h.svc.Stop)
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				h.svc.mu.Lock()
				end := h.svc.beginRemovalLocked("moved", "ch-a")
				h.svc.mu.Unlock()
				tc.run(h.svc, end, cancel)

				start := time.Now()
				h.svc.awaitRemovals(ctx, "moved", "ch-b")
				h.svc.awaitRemovals(ctx, "other", "ch-a")
				if took := time.Since(start); took != 0 {
					t.Fatalf("waited %v for someone else's removal", took)
				}
				h.svc.awaitRemovals(ctx, "moved", "ch-a")

				if took := time.Since(start); took != tc.want {
					t.Fatalf("waited %v, want %v", took, tc.want)
				}
			})
		})
	}
}
