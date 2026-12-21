package services

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/ws"
)

func TestVoicePreflightWhileInDM(t *testing.T) {
	s, _ := intruderHarness(t, connectPerms("caller"))
	s.BeginDMCall("dm", "caller", "")
	probe := models.VoiceTokenRequest{ChannelID: "ch1", Preflight: true}
	ctx := context.Background()
	if _, err := s.RequestVoiceToken(ctx, "denied", "", "", probe); err == nil {
		t.Fatal("allowed denied user")
	}
	resp, err := s.RequestVoiceToken(ctx, "caller", "", "", probe)
	if err != nil || !resp.CanJoin || resp.Token != "" || resp.MoveKey != "" {
		t.Fatalf("preflight failed or returned credentials: %v", err)
	}
	if _, err := s.GenerateToken(ctx, "caller", "", "", "ch1"); err == nil {
		t.Fatal("issued channel token during DM")
	}
	s.channelGetter = &testutil.MockChannelRepo{GetByIDFn: func(context.Context, string) (*models.Channel, error) {
		return &models.Channel{ID: "ch1", ServerID: "srv1", Type: models.ChannelTypeVoice, UserLimit: 1}, nil
	}}
	if _, err := s.RequestVoiceToken(ctx, "caller", "", "", probe); err == nil {
		t.Fatal("allowed full channel")
	}
}

func TestMovedInRestartReassert(t *testing.T) {
	for _, tc := range []struct {
		name                                   string
		marked, member, old, reassert, allowed bool
	}{
		{"still present", true, true, true, true, true},
		{"lost membership", true, false, true, true, false},
		{"new session", true, true, false, true, false},
		{"no move", false, true, true, true, false},
		{"fresh join", true, true, true, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, sfu := intruderHarness(t, viewOnly(), "moved")
			s.membership = memberOf{"srv1:moved": tc.member}
			at := s.startedAt.Add(-time.Second)
			if !tc.old {
				at = s.startedAt.Add(time.Second)
			}
			sfu.mu.Lock()
			sfu.joinedAtMs = map[string]int64{"moved": at.UnixMilli()}
			if tc.marked {
				sfu.attrs = map[string]map[string]string{"moved": {movedInAttribute: "1"}}
			}
			sfu.mu.Unlock()
			req := ws.VoiceJoin{UserID: "moved", ChannelID: "ch1", App: "app", JoinID: "join", Intent: ws.VoiceIntentJoin}
			if tc.reassert {
				req.Intent = ws.VoiceIntentReassert
			}
			err := s.JoinVoice(req)
			if !tc.allowed {
				if !errors.Is(err, ErrVoiceJoinRefused) {
					t.Fatalf("expected refusal, got %v", err)
				}
				return
			}
			st := s.GetUserVoiceState("moved")
			if err != nil || st == nil || !st.MovedIn || st.OwnerApp != req.App {
				t.Fatalf("lost moved call: %v, %+v", err, st)
			}
		})
	}
}

func TestVoiceRecoveryBoundToCurrentMove(t *testing.T) {
	s, _ := intruderHarness(t, viewOnly())
	s.membership = memberOf{"srv1:moved": true}
	s.states["moved"] = &models.VoiceState{ServerID: "srv1", ChannelID: "ch1", UserID: "moved", OwnerApp: "app", JoinID: "join", MovedIn: true}
	resume := func(app, join string) (*models.VoiceTokenResponse, error) {
		return s.RequestVoiceToken(context.Background(), "moved", "m", "", models.VoiceTokenRequest{ChannelID: "ch1", InstanceID: app, JoinID: join})
	}
	for _, p := range [][2]string{{"other", "join"}, {"app", "old"}, {"", ""}} {
		if _, err := resume(p[0], p[1]); err == nil {
			t.Fatal("other call admitted")
		}
	}
	resp, err := resume("app", "join")
	if err != nil || tokenClaims(t, resp.Token).Attributes[movedInAttribute] != "1" {
		t.Fatalf("cannot recover move: %v", err)
	}
	if s.movedJoinPendingLocked("ch1", "moved") {
		t.Fatal("rejoin issued a new admission bypass")
	}
	s.forceMoveGrants["moved"] = forceMoveGrant{channelID: "ch1", expiresAt: time.Now().Add(time.Minute)}
	if _, err := resume("app", "join"); err != nil {
		t.Fatal(err)
	}
	if _, err := resume("", ""); err == nil {
		t.Fatal("a named continuation left a reusable move grant")
	}
	s.membership = memberOf{}
	if _, err := resume("app", "join"); err == nil {
		t.Fatal("lost membership admitted")
	}
}

func TestVoiceRecoveryRefusesReplacedDevice(t *testing.T) {
	s, _ := intruderHarness(t, connectPerms("member"))
	s.states["member"].OwnerApp = "phone"
	s.states["member"].JoinID = "new"
	if _, err := s.RequestVoiceToken(context.Background(), "member", "m", "", models.VoiceTokenRequest{ChannelID: "ch1", InstanceID: "desktop", JoinID: "old"}); err == nil {
		t.Fatal("stale device received media")
	}
}

func TestVoiceRecoveryAfterStateLoss(t *testing.T) {
	s, _ := intruderHarness(t, connectPerms("caller"))
	req := models.VoiceTokenRequest{ChannelID: "ch1", InstanceID: "app", JoinID: "join"}
	check := func(want bool) {
		t.Helper()
		resp, err := s.RequestVoiceToken(context.Background(), "caller", "", "", req)
		if !want {
			if !errors.Is(err, ErrVoiceJoinRefused) {
				t.Fatalf("expected refusal, got %v", err)
			}
			return
		}
		if err != nil || resp.RoomName == "" || resp.RoomName != tokenClaims(t, resp.Token).Video.Room {
			t.Fatalf("missing or incorrect room for recovery: %v", err)
		}
	}
	check(true) // server restart, no call record
	s.calls.remember("caller", callFate{joinID: "join", kind: models.VoiceEndReaped, channelID: "ch1", ownerApp: "app", at: time.Now()})
	check(true)
	req.InstanceID = "other"
	check(false)
	req.InstanceID = "app"
	for _, kind := range []string{models.VoiceEndLeft, models.VoiceEndRemoved, fateReplaced} {
		s.calls.recordFate("caller", "join", kind, time.Now())
		check(false)
	}
}
