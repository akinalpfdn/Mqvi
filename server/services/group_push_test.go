package services

import (
	"context"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/push"
)

type groupFCM struct {
	disabledFCM
	sent chan []string
}

func (*groupFCM) Enabled() bool { return true }
func (f *groupFCM) Send(_ context.Context, tokens []string, n push.Notification) ([]string, error) {
	if n.Data["type"] != "group_dm" || n.Data["group_id"] != "g" || n.Data["membership_id"] != "m" || len(n.Data) != 3 {
		tokens = nil
	}
	f.sent <- tokens
	return nil, nil
}

func TestGroupDMPushRequiresCapableDevice(t *testing.T) {
	repo := &fakeTokenRepo{tokens: []models.PushToken{
		{Token: "legacy", TokenType: models.PushTokenTypeFCM},
		{Token: "new", TokenType: models.PushTokenTypeFCM, GroupDMs: true},
		{Token: "call", TokenType: models.PushTokenTypeAPNsVoIP, GroupDMs: true},
	}}
	sink := &groupFCM{sent: make(chan []string, 1)}
	s := NewPushService(sink, disabledAPNs{}, repo, fakeUsers{}, nil, nil, testPushConfig(0), nil, nil)
	s.NotifyGroup("b", "g", "m", func(context.Context) (bool, error) { return true, nil })
	select {
	case got := <-sink.sent:
		if len(got) != 1 || got[0] != "new" {
			t.Fatalf("tokens or routing data %v", got)
		}
	case <-time.After(time.Second):
		t.Fatal("missing group push")
	}
}
