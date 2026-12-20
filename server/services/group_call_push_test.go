package services

import (
	"context"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/repository"
)

type groupAPNs struct {
	disabledAPNs
	sent chan map[string]any
}

func (*groupAPNs) Enabled() bool { return true }
func (a *groupAPNs) SendVoIP(_ context.Context, token string, data map[string]any) error {
	data["test_token"] = token
	a.sent <- data
	return nil
}

func TestGroupCallPushAndNativeAnswer(t *testing.T) {
	f := groupCallFixture(t)
	ctx := t.Context()
	s := f.calls
	if _, err := f.db.Exec(`INSERT INTO sessions(id,user_id,token_hash,expires_at) VALUES('sid-g','g','r',datetime('now','+1 hour'))`); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewSQLitePushTokenRepo(f.db)
	register := NewPushTokenService(repo)
	add := func(token, platform, kind, device string, capable bool) *models.PushToken {
		t.Helper()
		row, err := register.RegisterToken(ctx, "g", "sid-g", &models.RegisterPushTokenRequest{Token: token, Platform: platform, TokenType: kind, DeviceID: device, GroupDMs: true, GroupCalls: capable})
		if err != nil {
			t.Fatal(err)
		}
		return row
	}
	add("legacy", "android", "fcm", "old", true)
	add("legacy", "android", "fcm", "old", false)
	android := add("android", "android", "fcm", "phone-g", true)
	ios := add("ios", "ios", "apns_voip", "ios-g", true)
	s.actions = NewRingActions(repo, repository.NewSQLiteSessionRepo(f.db))
	s.userGetter = fakeUserGetter{}
	sink := &recordingFCM{sent: make(chan struct{}, 4)}
	apns := &groupAPNs{sent: make(chan map[string]any, 4)}
	f.push = NewPushService(sink, apns, repo, fakeUsers{}, nil, nil, testPushConfig(0), s.actions, nil)
	start := f.do(t, "b", "start", "")
	c := f.byID[start.ID]
	r := c.ringing["g"]
	if r == nil {
		t.Fatal("push-only member missed ring")
	}
	wait := func() map[string]any {
		t.Helper()
		select {
		case data := <-apns.sent:
			return data
		case <-time.After(2 * time.Second):
			t.Fatal("missing VoIP delivery")
		}
		return nil
	}
	data := wait()
	if data["type"] != "group_call" || data["membership_id"] != r.Membership || data["call_id"] != c.id || data["ring_id"] != r.ID || data["group_call_id"] != c.id || data["ring_key"] != s.actions.key(r.ID, *ios) {
		t.Fatal("invalid iOS grant")
	}
	sent := sink.dataMessages()
	if len(sent) != 1 || sent[0].Data["call_id"] != c.id || sent[0].Data["ring_id"] != r.ID || sent[0].Data["type"] != "group_call" || sent[0].Data["group_call_id"] != c.id || sent[0].Data["ring_key"] != s.actions.key(r.ID, *android) || sent[0].TTL == nil || *sent[0].TTL > ringingTimeout {
		t.Fatal("wrong Android recipients or grant")
	}
	key := sent[0].Data["ring_key"]
	if _, err := s.RespondToRing(ctx, c.ringing["c"].ID, key, true); err == nil {
		t.Fatal("cross-recipient answer")
	}
	answer, err := s.RespondToRing(ctx, r.ID, key, true)
	if err != nil || answer.GroupCallID != c.id || answer.Token == "" || answer.EndKey == "" || answer.RejoinKey == "" {
		t.Fatalf("native answer: %v", err)
	}
	if _, err := s.RespondToRing(ctx, r.ID, key, false); err == nil {
		t.Fatal("replayed grant")
	}
	if err := s.KeepCallAlive(c.id, answer.EndKey); err != nil {
		t.Fatal(err)
	}
	if cancel := wait(); cancel["call_id"] != c.id || cancel["cancel"] != true || len(sink.dataMessages()) != 1 {
		t.Fatal("cancel did not target only other device")
	}
	cmd := f.command("g", "adopt", c.id)
	cmd.PreviousApp = answer.InstanceID
	f.sockets = groupSockets{}
	if _, err := f.run(ctx, "g", cmd); err != nil || c.peers["g"].grace != nil {
		t.Fatalf("page adoption: %v", err)
	}
	if err := s.EndCallWithKey(c.id, answer.EndKey); err != nil || len(c.peers) != 1 || len(c.ringing) != 5 {
		t.Fatalf("hangup: %v", err)
	}
}
