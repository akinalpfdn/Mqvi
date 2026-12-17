package services

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

type ringSessionStub struct{ session *models.Session }

func (r ringSessionStub) GetByID(context.Context, string) (*models.Session, error) {
	return r.session, nil
}

func notificationFixture(t *testing.T) (*P2PCallService, string, *fakeTokenRepo) {
	s, _ := mediaFixture()
	s.graceWindow = time.Minute
	s.userGetter = fakeUserGetter{}
	s.urlSigner = fakeURLSigner{}
	s.activeCalls["x"].Status = models.P2PCallStatusRinging
	device, sid := "phone", "b"
	token := models.PushToken{ID: "push", UserID: "rcv", Token: "token", Platform: "android", TokenType: "fcm", DeviceID: &device, SessionID: &sid}
	repo := &fakeTokenRepo{tokens: []models.PushToken{token}}
	s.actions = NewRingActions(repo, ringSessionStub{&models.Session{UserID: "rcv", ExpiresAt: time.Now().Add(time.Hour)}})
	t.Cleanup(func() { s.mu.Lock(); defer s.mu.Unlock(); s.stopGraceTimer("x", "rcv") })
	return s, s.actions.key("x", token), repo
}

func TestNotificationAnswer(t *testing.T) {
	s, key, repo := notificationFixture(t)
	ctx := t.Context()
	if _, err := s.RespondToRing(ctx, "x", s.actions.key("another", repo.tokens[0]), true); err == nil {
		t.Fatal("wrong ring")
	}
	answer, err := s.RespondToRing(ctx, "x", key, true)
	if err != nil || answer.Token == "" || answer.EndKey == "" || answer.KeepAliveMs == "" {
		t.Fatalf("missing grant: %v", err)
	}
	if err := s.KeepCallAlive("x", answer.EndKey); err != nil {
		t.Fatal(err)
	}
	if s.graceTimers[graceKey("x", "rcv")] == nil {
		t.Fatal("no bounded native grace")
	}
	for _, accept := range []bool{true, false} {
		if _, err := s.RespondToRing(ctx, "x", key, accept); err == nil {
			t.Fatal("replay accepted")
		}
	}
	if err := s.AdoptCall("rcv", "new", "page", "phone", "x", answer.InstanceID); err != nil {
		t.Fatal(err)
	}
	if s.graceTimers[graceKey("x", "rcv")] != nil {
		t.Fatal("adopt left a timer")
	}
	if _, err := s.TokenForCall(ctx, "rcv", "x", "page", "b"); err != nil {
		t.Fatal(err)
	}
}

func TestNotificationRevokedAndDeclined(t *testing.T) {
	s, key, r := notificationFixture(t)
	original := r.tokens[0]
	other := "changed"
	r.tokens[0].SessionID = &other
	if _, err := s.RespondToRing(t.Context(), "x", key, true); err == nil {
		t.Fatal("session replaced")
	}
	r.tokens = nil
	if _, err := s.RespondToRing(t.Context(), "x", key, false); err == nil {
		t.Fatal("registration gone")
	}
	r.tokens = []models.PushToken{original}
	if _, err := s.RespondToRing(t.Context(), "x", key, false); err != nil || callExists(s, "x") {
		t.Fatalf("decline: %v", err)
	}
}

func TestNotificationGrantFailureEndsCall(t *testing.T) {
	s, key, _ := notificationFixture(t)
	s.rooms = &testCallRooms{create: func(string) error { return errors.New("offline") }}
	if _, err := s.RespondToRing(t.Context(), "x", key, true); err == nil || callExists(s, "x") {
		t.Fatal("failed admission kept the call")
	}
}

func TestNotificationEachInstallationGetsOnlyItsOwnAction(t *testing.T) {
	s, key, r := notificationFixture(t)
	other := r.tokens[0]
	device := "tablet"
	other.ID, other.Token, other.DeviceID = "other", "other-token", &device
	r.tokens = append(r.tokens, other)
	sink := &recordingFCM{sent: make(chan struct{}, 2)}
	p := NewPushService(sink, nil, r, fakeUsers{}, nil, nil, testPushConfig(0), s.actions, nil)
	p.NotifyCall("rcv", "Caller", models.P2PCallTypeVoice, "x", "caller", nil)
	for range 2 {
		select {
		case <-sink.sent:
		case <-time.After(time.Second):
			t.Fatal("missing push")
		}
	}
	sink.mu.Lock()
	defer sink.mu.Unlock()
	if len(sink.data) != 2 {
		t.Fatal("expected individual deliveries")
	}
	first, second := sink.data[0].Data, sink.data[1].Data
	if first["ring_key"] != key || second["ring_key"] == key || second["ring_key"] != s.actions.key("x", other) ||
		first["registration_id"] != "push" || second["registration_id"] != "other" {
		t.Fatal("registration and action must match")
	}
}

func TestNotificationCannotUseExpiredSession(t *testing.T) {
	s, key, _ := notificationFixture(t)
	s.actions.sessions = ringSessionStub{&models.Session{UserID: "rcv", ExpiresAt: time.Now().Add(-time.Second)}}
	for _, answer := range []bool{false, true} {
		if _, err := s.RespondToRing(t.Context(), "x", key, answer); err == nil {
			t.Fatal("expired session changed the call")
		}
	}
	if s.activeCalls["x"].Status != models.P2PCallStatusRinging {
		t.Fatal("ring lost")
	}
}

type ringAPNs struct {
	disabledAPNs
	payloads map[string]map[string]any
}

func (a *ringAPNs) Enabled() bool { return true }
func (a *ringAPNs) SendVoIP(_ context.Context, token string, payload map[string]any) error {
	a.payloads[token] = payload
	return nil
}

func TestNotificationVoIPRegistrationAndAdoption(t *testing.T) {
	s, _, r := notificationFixture(t)
	phone := r.tokens[0]
	phone.Platform, phone.TokenType = "ios", models.PushTokenTypeAPNsVoIP
	tablet, legacy, alert := phone, phone, phone
	device := "ipad"
	tablet.ID, tablet.Token, tablet.DeviceID = "tablet", "tablet-token", &device
	legacy.ID, legacy.Token, legacy.SessionID = "legacy", "old-token", nil
	alert.TokenType = models.PushTokenTypeFCM
	r.tokens = []models.PushToken{phone, tablet, legacy}
	sink := &ringAPNs{payloads: make(map[string]map[string]any)}
	p := NewPushService(disabledFCM{}, sink, r, fakeUsers{}, nil, nil, testPushConfig(0), s.actions, nil)
	rung := make(chan []string, 1)
	p.NotifyCall("rcv", "Caller", models.P2PCallTypeVideo, "x", "caller", func(devices []string) { rung <- devices })
	awaitRung(t, rung)
	for _, reg := range []models.PushToken{phone, tablet} {
		data := sink.payloads[reg.Token]
		if data["registration_id"] != reg.ID || data["ring_key"] != s.actions.key("x", reg) || data["call_type"] != "video" {
			t.Fatal("wrong VoIP action or recipient")
		}
	}
	if len(sink.payloads) != 3 || sink.payloads[legacy.Token]["ring_key"] != nil || s.actions.key("x", alert) != "" {
		t.Fatal("unbound or non-VoIP iOS registration received an action")
	}
	key := sink.payloads[phone.Token]["ring_key"].(string)
	answer, err := s.RespondToRing(t.Context(), "x", key, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.RespondToRing(t.Context(), "x", s.actions.key("x", tablet), false); err == nil {
		t.Fatal("late decline undid the accepted call")
	}
	if err := s.AdoptCall("rcv", "new", "page", "phone", "x", answer.InstanceID); err != nil {
		t.Fatal(err)
	}
}

type rotateOnLookup struct {
	fakeUserGetter
	calls *P2PCallService
}

func (g rotateOnLookup) GetByID(ctx context.Context, id string) (*models.User, error) {
	g.calls.RetagCallSession(id, "b", "new")
	return g.fakeUserGetter.GetByID(ctx, id)
}

func TestNotificationRotationDuringVerification(t *testing.T) {
	for _, accept := range []bool{true, false} {
		s, key, _ := notificationFixture(t)
		s.userGetter = rotateOnLookup{calls: s}
		if _, err := s.RespondToRing(t.Context(), "x", key, accept); !errors.Is(err, pkg.ErrForbidden) {
			t.Fatalf("stale action (accept=%v) got %v", accept, err)
		}
		if c := s.activeCalls["x"]; c == nil || c.Status != models.P2PCallStatusRinging {
			t.Fatal("ring consumed by stale action")
		}
	}
}

func TestCallRevokedWithoutSocket(t *testing.T) {
	s, key, _ := notificationFixture(t)
	answer, err := s.RespondToRing(t.Context(), "x", key, true)
	if err != nil {
		t.Fatal(err)
	}
	s.RevokeCallSessions("rcv", func(sid string) bool { return sid == "sibling" })
	if err := s.KeepCallAlive("x", answer.EndKey); err != nil {
		t.Fatal(err)
	}
	s.RevokeCallSessions("rcv", func(sid string) bool { return sid == "b" })
	if callExists(s, "x") || len(s.userCalls) != 0 || len(s.graceTimers) != 0 || len(s.roomDeletes) != 1 {
		t.Fatal("revoked native call retained state")
	}
	if err := s.KeepCallAlive("x", answer.EndKey); err == nil {
		t.Fatal("heartbeat revived revoked call")
	}
}

type revokeOnLookup struct {
	fakeUserGetter
	calls *P2PCallService
	sid   string
}

func (g revokeOnLookup) GetByID(ctx context.Context, id string) (*models.User, error) {
	g.calls.RevokeCallSessions(id, func(sid string) bool { return sid == g.sid })
	return g.fakeUserGetter.GetByID(ctx, id)
}
func TestRingRevocationDuringVerification(t *testing.T) {
	for _, accept := range []bool{true, false} {
		s, key, _ := notificationFixture(t)
		s.userGetter = revokeOnLookup{calls: s, sid: "b"}
		if _, err := s.RespondToRing(t.Context(), "x", key, accept); !errors.Is(err, pkg.ErrForbidden) {
			t.Fatalf("revoked push accepted: %v", err)
		}
		if s.activeCalls["x"].Status != models.P2PCallStatusRinging {
			t.Fatal("consumed sibling ring")
		}
		s.userGetter = revokeOnLookup{calls: s, sid: "other"}
		if _, err := s.RespondToRing(t.Context(), "x", key, accept); err != nil {
			t.Fatal(err)
		}
	}
}
func TestCallRevocationDuringRing(t *testing.T) {
	s, _, _ := notificationFixture(t)
	s.RetagCallSession("caller", "a", "new")
	s.RevokeCallSessions("caller", func(sid string) bool { return sid != "new" })
	if !callExists(s, "x") {
		t.Fatal("retagged owner lost call")
	}
	s.RevokeCallSessions("caller", func(sid string) bool { return sid == "new" })
	if callExists(s, "x") || len(s.userCalls) > 0 {
		t.Fatal("still ringing")
	}
}
