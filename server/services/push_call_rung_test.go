package services

import (
	"context"
	"reflect"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
)

// An iOS app that also showed its own incoming-call screen raced CallKit: answered in the app right
// after the ring, the DM call's audio session could not be activated (measured 2026-12-11). The ring
// now tells the receiver's apps which devices CallKit is ringing, so those leave answering to it.

type dndUsers struct{}

func (dndUsers) GetByID(_ context.Context, id string) (*models.User, error) {
	return &models.User{ID: id, Username: id, PrefStatus: models.UserStatusDND}, nil
}

func awaitRung(t *testing.T, rung <-chan []string) []string {
	t.Helper()
	select {
	case devices := <-rung:
		return devices
	case <-time.After(2 * time.Second):
		t.Fatal("the ring's devices were never reported")
		return nil
	}
}

func TestNotifyCall_ReportsTheDevicesWhoseCallKitRang(t *testing.T) {
	phone, tablet := "phone-device", "tablet-device"
	repo := &fakeTokenRepo{tokens: []models.PushToken{
		{Token: "voip-phone", TokenType: models.PushTokenTypeAPNsVoIP, Platform: "ios", DeviceID: &phone},
		{Token: "voip-tablet", TokenType: models.PushTokenTypeAPNsVoIP, Platform: "ios", DeviceID: &tablet},
		// Predates device ids: it rings, but no app can tell it is the one.
		{Token: "voip-old", TokenType: models.PushTokenTypeAPNsVoIP, Platform: "ios"},
	}}
	sink := &capturingAPNs{sent: make(chan string, 4)}
	s := NewPushService(disabledFCM{}, sink, repo, fakeUsers{}, nil, nil, testPushConfig(0), nil, nil)
	rung := make(chan []string, 1)

	s.NotifyCall("rcv", "Alice", models.P2PCallTypeVoice, "call1", "alice", func(devices []string) { rung <- devices })

	got := awaitRung(t, rung)
	if !reflect.DeepEqual(got, []string{phone, tablet}) && !reflect.DeepEqual(got, []string{tablet, phone}) {
		t.Fatalf("reported %v, want the phone and the tablet", got)
	}
}

func TestNotifyCall_ReportsNoCallKitWhenTheRingIsWithheld(t *testing.T) {
	phone := "phone-device"
	repo := &fakeTokenRepo{tokens: []models.PushToken{
		{Token: "voip-phone", TokenType: models.PushTokenTypeAPNsVoIP, Platform: "ios", DeviceID: &phone},
	}}
	sink := &capturingAPNs{sent: make(chan string, 4)}
	s := NewPushService(disabledFCM{}, sink, repo, dndUsers{}, nil, nil, testPushConfig(0), nil, nil)
	rung := make(chan []string, 1)

	s.NotifyCall("rcv", "Alice", models.P2PCallTypeVoice, "call1", "alice", func(devices []string) { rung <- devices })

	if got := awaitRung(t, rung); len(got) != 0 {
		t.Fatalf("reported %v for a do-not-disturb receiver, whose CallKit never rings", got)
	}
}

func TestNotifyCall_ReportsNoCallKitWithoutPushConfigured(t *testing.T) {
	logger := &fakeClientErrorLogger{}
	s := NewPushService(disabledFCM{}, disabledAPNs{}, &fakeTokenRepo{}, fakeUsers{}, nil, nil, testPushConfig(0), nil, logger)
	rung := make(chan []string, 1)

	s.NotifyCall("rcv", "Alice", models.P2PCallTypeVoice, "call1", "alice", func(devices []string) { rung <- devices })

	if got := awaitRung(t, rung); len(got) != 0 {
		t.Fatalf("reported %v with no push configured", got)
	}
	if len(logger.logs) != 1 || logger.logs[0].metadata["reason"] != "disabled" {
		t.Fatalf("missing disabled result: %v", logger.logs)
	}
}
