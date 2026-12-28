package services

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/ws"
)

// moveHub keeps which app each event was addressed to; "" is every device of the user.
type moveHub struct {
	recordingHub
	mu   sync.Mutex
	told []movedNotice
}

type movedNotice struct {
	user, app, call string
	seq             int
}

func (h *moveHub) BroadcastToUserApp(user, app string, e ws.Event) {
	if data, ok := e.Data.(ws.CallMovedData); ok && e.Op == ws.OpCallMoved {
		h.mu.Lock()
		defer h.mu.Unlock()
		h.told = append(h.told, movedNotice{user, app, data.CallID, data.MoveSeq})
	}
}

func (h *moveHub) notices() []movedNotice {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.told)
}

type moveUsers struct{ fail bool }

func (u *moveUsers) GetByID(_ context.Context, id string) (*models.User, error) {
	if u.fail {
		return nil, errors.New("database is locked")
	}
	return &models.User{ID: id, Username: id}, nil
}
func (u *moveUsers) GetActiveByID(ctx context.Context, id string) (*models.User, error) {
	return u.GetByID(ctx, id)
}

type plainSigner struct{ FileURLSigner }

func (plainSigner) SignURLPtr(u *string) *string { return u }

// The caller holds the call on app1; "laptop" is the same user's other device under its own login.
func moveFixture(grace time.Duration) (*P2PCallService, *moveHub, *testCallRooms) {
	s, rooms := mediaFixture()
	hub := &moveHub{}
	s.hub, s.userGetter, s.urlSigner, s.graceWindow = hub, &moveUsers{}, plainSigner{}, grace
	s.sessions = testCallSessions{"caller-sess": "a", "laptop": "laptop-login", "tablet": "tablet-login", "rcv-sess": "b"}
	c := s.activeCalls["x"]
	c.ReceiverEndKey, c.ReceiverDeviceID = "rcv-key", "rcv-device"
	c.AcceptedAt = time.Now().Add(-time.Minute)
	c.MediaInstanceID = "west"
	return s, hub, rooms
}

func mustMove(t *testing.T, s *P2PCallService, user, sid, socket string) *models.P2PCallBroadcast {
	t.Helper()
	out, err := s.MoveCall(t.Context(), user, sid, socket, "x")
	if err != nil {
		t.Fatalf("move to %s: %v", socket, err)
	}
	return out
}

func TestMovingACallHandsOverOneSideOnly(t *testing.T) {
	s, hub, _ := moveFixture(time.Minute)
	before := *s.activeCalls["x"]

	out := mustMove(t, s, "caller", "laptop-login", "laptop")

	c := s.activeCalls["x"]
	if c.CallerInstanceID != "laptop-app" || c.CallerSessionID != "laptop" || c.CallerAuthSessionID != "laptop-login" || c.CallerDeviceID != "laptop-device" {
		t.Fatalf("the side is not the laptop's: %+v", c)
	}
	if out.EndKey == "" || out.EndKey == before.CallerEndKey || out.EndKey != c.CallerEndKey || out.MoveSeq != 1 {
		t.Fatalf("the new device needs its own key: %+v", out)
	}
	if out.AcceptedAt == nil || !out.AcceptedAt.Equal(before.AcceptedAt) || out.Status != models.P2PCallStatusActive {
		t.Fatalf("the running time must carry on: %+v", out)
	}
	if c.ReceiverInstanceID != before.ReceiverInstanceID || c.ReceiverSessionID != before.ReceiverSessionID ||
		c.ReceiverAuthSessionID != before.ReceiverAuthSessionID || c.ReceiverEndKey != before.ReceiverEndKey ||
		c.ReceiverDeviceID != before.ReceiverDeviceID || !c.AcceptedAt.Equal(before.AcceptedAt) || c.ReceiverMoves != 0 {
		t.Fatalf("the other side changed: %+v", c)
	}
	if got := hub.notices(); !slices.Equal(got, []movedNotice{{"caller", "app1", "x", 1}}) {
		t.Fatalf("only the old app is told: %+v", got)
	}
	for _, e := range hub.sent {
		t.Fatalf("a move is not announced to every device: %+v", e)
	}
	if _, err := s.TokenForCall(t.Context(), "caller", "x", "laptop-app", "laptop-login"); err != nil {
		t.Fatalf("the new device gets no media: %v", err)
	}
	if _, err := s.TokenForCall(t.Context(), "caller", "x", "app1", "a"); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("the old device still gets media: %v", err)
	}
	// The receiver can do the same, with its own count.
	s.sessions = testCallSessions{"tablet": "tablet-login"}
	if out := mustMove(t, s, "rcv", "tablet-login", "tablet"); out.MoveSeq != 1 || c.ReceiverInstanceID != "tablet-app" || c.CallerInstanceID != "laptop-app" {
		t.Fatalf("receiver's move: %+v", c)
	}
}

func TestWhoMayMoveACall(t *testing.T) {
	for _, tc := range []struct {
		name, user, sid, socket, id string
		status                      models.P2PCallStatus
		want                        error
	}{
		{"outsider", "third", "laptop-login", "laptop", "x", models.P2PCallStatusActive, pkg.ErrForbidden},
		{"another login's socket", "caller", "a", "laptop", "x", models.P2PCallStatusActive, pkg.ErrForbidden},
		{"unknown socket", "caller", "laptop-login", "gone", "x", models.P2PCallStatusActive, pkg.ErrForbidden},
		{"no socket", "caller", "laptop-login", "", "x", models.P2PCallStatusActive, pkg.ErrForbidden},
		{"no login", "caller", "", "laptop", "x", models.P2PCallStatusActive, pkg.ErrForbidden},
		{"still ringing", "caller", "laptop-login", "laptop", "x", models.P2PCallStatusRinging, pkg.ErrConflict},
		{"ended", "caller", "laptop-login", "laptop", "ended", models.P2PCallStatusActive, pkg.ErrNotFound},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, hub, _ := moveFixture(time.Minute)
			s.activeCalls["x"].Status = tc.status
			before := *s.activeCalls["x"]
			out, err := s.MoveCall(t.Context(), tc.user, tc.sid, tc.socket, tc.id)
			if out != nil || !errors.Is(err, tc.want) {
				t.Fatalf("got %+v, %v", out, err)
			}
			if *s.activeCalls["x"] != before || len(hub.notices()) != 0 {
				t.Fatal("a refused move changed the call")
			}
		})
	}
}

func TestAFailedLookupLeavesTheCallWhereItIs(t *testing.T) {
	s, hub, _ := moveFixture(time.Minute)
	s.userGetter = &moveUsers{fail: true}
	before := *s.activeCalls["x"]
	if _, err := s.MoveCall(t.Context(), "caller", "laptop-login", "laptop", "x"); err == nil {
		t.Fatal("expected the lookup error")
	}
	if *s.activeCalls["x"] != before || len(hub.notices()) != 0 {
		t.Fatal("the call moved without the new device knowing")
	}
}

func TestRepeatingAMoveGivesTheSameAnswer(t *testing.T) {
	s, hub, _ := moveFixture(time.Minute)
	first := mustMove(t, s, "caller", "laptop-login", "laptop")
	again := mustMove(t, s, "caller", "laptop-login", "laptop")
	if again.EndKey != first.EndKey || again.MoveSeq != first.MoveSeq || len(hub.notices()) != 1 {
		t.Fatalf("a repeat is a new move: %+v then %+v", first, again)
	}
}

func TestTheLaterDeviceHoldsTheCallAndMovingBackWorks(t *testing.T) {
	s, hub, _ := moveFixture(time.Minute)
	first := mustMove(t, s, "caller", "laptop-login", "laptop")
	mustMove(t, s, "caller", "tablet-login", "tablet")
	back := mustMove(t, s, "caller", "laptop-login", "laptop")

	if back.EndKey == first.EndKey {
		t.Fatal("a key from an earlier visit works again")
	}
	want := []movedNotice{{"caller", "app1", "x", 1}, {"caller", "laptop-app", "x", 2}, {"caller", "tablet-app", "x", 3}}
	if got := hub.notices(); !slices.Equal(got, want) {
		t.Fatalf("got %+v", got)
	}
	// The laptop holds move 3: its late notice about move 2 must read as older.
	if back.MoveSeq != 3 {
		t.Fatalf("move seq %d", back.MoveSeq)
	}
}

// Everything the old device can still send, each against a call that has moved on.
func TestTheOldDeviceCannotTouchAMovedCall(t *testing.T) {
	for name, act := range map[string]func(*testing.T, *P2PCallService){
		"hang-up with its stored key": func(t *testing.T, s *P2PCallService) { _ = s.EndCallWithKey("x", "key") },
		"queued hang-up":              func(t *testing.T, s *P2PCallService) { _ = s.EndCall("caller", "app1", "device", "x") },
		"decline":                     func(t *testing.T, s *P2PCallService) { _ = s.DeclineCall("caller", "app1", "device", "x") },
		"its socket dies":             func(t *testing.T, s *P2PCallService) { s.HandleSessionDisconnect("caller", "caller-sess", false) },
		"its session is revoked": func(t *testing.T, s *P2PCallService) {
			s.RevokeCallSessions("caller", func(sid string) bool { return sid == "a" })
		},
		"its app restarts": func(t *testing.T, s *P2PCallService) { s.ReleaseReplacedApp("caller", "app1-next", "device", "") },
		"its page reloads": func(t *testing.T, s *P2PCallService) {
			_ = s.AdoptCall("caller", "caller-sess", "app1-next", "device", "x", "app1")
		},
		"keep-alive": func(t *testing.T, s *P2PCallService) {
			// A sleeping phone learns only here that it is no longer in the call.
			if err := s.KeepCallAlive("x", "key"); !errors.Is(err, pkg.ErrForbidden) {
				t.Fatalf("the old key: %v", err)
			}
		},
		"resume": func(t *testing.T, s *P2PCallService) { _ = s.ResumeCall("caller", "caller-sess", "app1", "x") },
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				s, _, _ := moveFixture(20 * time.Second)
				mustMove(t, s, "caller", "laptop-login", "laptop")
				moved := *s.activeCalls["x"]
				act(t, s)
				time.Sleep(time.Minute)
				synctest.Wait()
				if now := s.activeCalls["x"]; now == nil || *now != moved {
					t.Fatalf("the moved call changed: %+v", now)
				}
			})
		})
	}
}

func TestAMoveStopsTheOldDevicesTimers(t *testing.T) {
	for _, native := range []bool{false, true} {
		synctest.Test(t, func(t *testing.T) {
			s, _, _ := moveFixture(20 * time.Second)
			s.HandleSessionDisconnect("caller", "caller-sess", native)
			time.Sleep(19 * time.Second)
			mustMove(t, s, "caller", "laptop-login", "laptop")
			if len(s.graceTimers) != 0 || len(s.nativeAbsent) != 0 {
				t.Fatalf("native=%v: the old device's window is still open", native)
			}
			time.Sleep(5 * time.Hour)
			if s.activeCalls["x"] == nil {
				t.Fatalf("native=%v: the old device's window ended the moved call", native)
			}
		})
	}
}

func TestTheNewDeviceOwnsItsSide(t *testing.T) {
	t.Run("its key hangs up", func(t *testing.T) {
		s, _, _ := moveFixture(time.Minute)
		out := mustMove(t, s, "caller", "laptop-login", "laptop")
		if err := s.EndCallWithKey("x", out.EndKey); err != nil || s.activeCalls["x"] != nil {
			t.Fatalf("hang-up: %v", err)
		}
	})
	t.Run("its revoked session ends the call", func(t *testing.T) {
		s, _, _ := moveFixture(time.Minute)
		mustMove(t, s, "caller", "laptop-login", "laptop")
		s.RevokeCallSessions("caller", func(sid string) bool { return sid == "laptop-login" })
		if s.activeCalls["x"] != nil {
			t.Fatal("a signed-out device kept the call")
		}
	})
	t.Run("its lost socket ends the call after the window", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, _, _ := moveFixture(20 * time.Second)
			mustMove(t, s, "caller", "laptop-login", "laptop")
			s.HandleSessionDisconnect("caller", "laptop", false)
			time.Sleep(21 * time.Second)
			synctest.Wait()
			if s.activeCalls["x"] != nil {
				t.Fatal("the call outlived both devices")
			}
		})
	})
}

func TestAWrongKeyIsNotToldAboutACallThatNeverMoved(t *testing.T) {
	s, _, _ := moveFixture(time.Minute)
	if err := s.KeepCallAlive("x", "guess"); errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("a call that never moved must answer as if there were none")
	}
	mustMove(t, s, "caller", "laptop-login", "laptop")
	if err := s.KeepCallAlive("x", "rcv-key"); err != nil {
		t.Fatalf("the side that stayed was refused: %v", err)
	}
	if err := s.KeepCallAlive("over", "key"); errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("a call that is over is not one that moved")
	}
}

func TestOnlyTheDeviceACallMovedToGetsBackIntoTheRoom(t *testing.T) {
	s, hub, _ := moveFixture(time.Minute)
	for _, key := range []string{"", "key", "rcv-key"} {
		if _, err := s.RejoinCall(t.Context(), "x", key); !errors.Is(err, pkg.ErrForbidden) {
			t.Fatalf("a call that never moved gave a token for %q: %v", key, err)
		}
	}
	first := mustMove(t, s, "caller", "laptop-login", "laptop")
	if first.RejoinKey == "" || first.RejoinKey == first.EndKey {
		t.Fatalf("no key of its own: %+v", first)
	}
	if again := mustMove(t, s, "caller", "laptop-login", "laptop"); again.RejoinKey != first.RejoinKey {
		t.Fatal("a repeated answer changed the key")
	}
	if grant, err := s.RejoinCall(t.Context(), "x", first.RejoinKey); err != nil || grant.Token == "" {
		t.Fatalf("rejoin: %v", err)
	}
	// The end key reaches all of the user's devices, so it must not open the room.
	for _, key := range []string{"", first.EndKey} {
		if _, err := s.RejoinCall(t.Context(), "x", key); !errors.Is(err, pkg.ErrForbidden) {
			t.Fatalf("%q opened the room: %v", key, err)
		}
	}
	second := mustMove(t, s, "caller", "tablet-login", "tablet")
	if _, err := s.RejoinCall(t.Context(), "x", first.RejoinKey); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("the device it left got back in: %v", err)
	}
	if now, err := s.CurrentCall(t.Context(), "caller"); err != nil || now.RejoinKey != "" {
		t.Fatalf("every device can read the key: %+v %v", now, err)
	}
	_ = s.ResumeCall("caller", "tablet", "tablet-app", "x")
	for _, e := range hub.sent {
		if data, ok := e.event.Data.(map[string]string); ok && slices.Contains(slices.Collect(maps.Values(data)), second.RejoinKey) {
			t.Fatalf("an event to all devices carries the key: %+v", e)
		}
	}
	if err := s.EndCallWithKey("x", second.EndKey); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RejoinCall(t.Context(), "x", second.RejoinKey); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("a call that is over gave a token: %v", err)
	}
}

func TestAnOldAppAskingToResumeIsToldTheCallMoved(t *testing.T) {
	s, hub, _ := moveFixture(time.Minute)
	// Before any move, another device asking about the call is not told that it lost one.
	_ = s.ResumeCall("caller", "laptop", "laptop-app", "x")
	if got := hub.notices(); len(got) != 0 {
		t.Fatalf("told %+v", got)
	}
	mustMove(t, s, "caller", "laptop-login", "laptop")
	_ = s.ResumeCall("caller", "caller-sess", "app1", "x")
	want := []movedNotice{{"caller", "app1", "x", 1}, {"caller", "app1", "x", 1}}
	if got := hub.notices(); !slices.Equal(got, want) {
		t.Fatalf("got %+v", got)
	}
	// A nameless app would make the notice reach every device, the holder included.
	_ = s.ResumeCall("caller", "caller-sess", "", "x")
	if got := hub.notices(); len(got) != 2 {
		t.Fatalf("a nameless app was told: %+v", got)
	}
}

func TestAMoveTakesTheOldShareOutBeforeANewOne(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s, _, rooms := moveFixture(time.Minute)
		release := make(chan struct{})
		var mu sync.Mutex
		var removed []string
		rooms.removeFn = func(_ context.Context, room callRoom, id string) error {
			<-release
			mu.Lock()
			defer mu.Unlock()
			removed = append(removed, room.instanceID+" "+room.name+" "+id)
			return nil
		}
		mustMove(t, s, "caller", "laptop-login", "laptop")
		granted := make(chan error, 1)
		go func() {
			_, err := s.ScreenShareTokenForCall(t.Context(), "caller", "x", "laptop-app", "laptop-login")
			granted <- err
		}()
		synctest.Wait()
		select {
		case err := <-granted:
			t.Fatalf("a share was granted before the old one was gone: %v", err)
		default:
		}
		// The other side's share has nothing to wait for.
		if _, err := s.ScreenShareTokenForCall(t.Context(), "rcv", "x", "app2", "b"); err != nil {
			t.Fatal(err)
		}
		close(release)
		if err := <-granted; err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(removed, []string{"west " + callRoomNameFor("x") + " caller_ss"}) {
			t.Fatalf("removed %v: the main connection is pushed out by the new device, never removed", removed)
		}
		synctest.Wait()
		if len(s.shareRemovals) != 0 {
			t.Fatal("a finished removal is kept")
		}
	})
}

func TestAnOldShareThatCannotBeRemovedIsRetriedAndLogged(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s, _, rooms := moveFixture(time.Minute)
		logs := &captureLogger{}
		s.SetAppLogger(logs)
		tries := 0
		rooms.removeFn = func(context.Context, callRoom, string) error { tries++; return errors.New("unavailable") }
		mustMove(t, s, "caller", "laptop-login", "laptop")
		time.Sleep(time.Minute)
		synctest.Wait()
		if tries != shareRemovalAttempts || s.activeCalls["x"] == nil {
			t.Fatalf("%d tries", tries)
		}
		if _, err := s.ScreenShareTokenForCall(t.Context(), "caller", "x", "laptop-app", "laptop-login"); err != nil {
			t.Fatalf("the new device may still share: %v", err)
		}
		if !slices.ContainsFunc(logs.entries, func(e capturedLog) bool { return strings.Contains(e.message, "screen share not removed") }) {
			t.Fatalf("logged %v", logs.entries)
		}
	})
}

func TestATokenAskedForByTheOldDeviceDuringAMoveIsRefused(t *testing.T) {
	s, _, rooms := moveFixture(time.Minute)
	rooms.create = func(string) error {
		rooms.create = nil
		mustMove(t, s, "caller", "laptop-login", "laptop")
		return nil
	}
	if _, err := s.TokenForCall(t.Context(), "caller", "x", "app1", "a"); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("got %v", err)
	}
}

func TestCurrentCallCarriesNoKey(t *testing.T) {
	s, _, _ := moveFixture(time.Minute)
	for _, user := range []string{"caller", "rcv"} {
		got, err := s.CurrentCall(t.Context(), user)
		if err != nil || got == nil || got.ID != "x" || got.AcceptedAt == nil {
			t.Fatalf("%s: %+v, %v", user, got, err)
		}
		if got.EndKey != "" || got.KeepAliveMs != "" || got.InitiatedBy != "" || got.InitiatedByInstance != "" || got.MoveSeq != 0 {
			t.Fatalf("%s sees more than the call: %+v", user, got)
		}
	}
	if got, err := s.CurrentCall(t.Context(), "third"); got != nil || err != nil {
		t.Fatalf("an outsider sees %+v, %v", got, err)
	}
	s.activeCalls["x"].Status = models.P2PCallStatusRinging
	if got, _ := s.CurrentCall(t.Context(), "caller"); got != nil {
		t.Fatal("a ringing call cannot be continued")
	}
}
