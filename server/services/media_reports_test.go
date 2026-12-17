package services

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/apns"
)

func TestMediaReports(t *testing.T) {
	logger := &fakeClientErrorLogger{}
	s := NewClientErrorService(logger)
	one, two := "one", "two"
	r := ClientErrorReport{Event: "soundboard.download.failed", Code: 403, Scope: "dm", DeviceModel: "iPhone15,3", OSVersion: "18.1", AppVersion: "1.2", AppBuild: "42", Platform: "ios", OccurredAt: time.Now().UnixMilli(), Message: "secret", Stack: "secret", Route: "secret"}
	s.Record([]ClientErrorReport{r}, nil)
	s.Record([]ClientErrorReport{r, r, {Event: "apns.voip.accepted", Message: "secret"}}, &one)
	s.Record([]ClientErrorReport{r}, &two)
	r.DeviceModel = "https://secret"
	r.Scope = "channel"
	s.Record([]ClientErrorReport{r}, &two)
	if len(logger.logs) != 3 {
		t.Fatalf("got %v", logger.logs)
	}
	first := logger.logs[0]
	if first.category != models.LogCategorySoundboard || first.userID != &one || first.metadata["code"] != "403" || first.metadata["device_model"] != "iPhone15,3" || first.metadata["occurred_at"] == "" || strings.Contains(fmt.Sprint(logger.logs), "secret") {
		t.Fatalf("unexpected logs %v", logger.logs)
	}
}

func TestIncomingReportsKeepSeparateCalls(t *testing.T) {
	logger := &fakeClientErrorLogger{}
	s := NewClientErrorService(logger)
	user := "account"
	now := time.Now()
	r := ClientErrorReport{Event: "callkit.incoming.refused", OccurredAt: now.Add(-time.Minute).UnixMilli()}
	s.Record([]ClientErrorReport{r, r}, &user)
	r.OccurredAt = now.UnixMilli()
	s.Record([]ClientErrorReport{r}, &user)
	if len(logger.logs) != 2 || logger.logs[1].category != models.LogCategoryCallKit {
		t.Fatalf("got %v", logger.logs)
	}
}

func TestAPNsDiagnostics(t *testing.T) {
	logger := &fakeClientErrorLogger{}
	cfg := testPushConfig(0)
	cfg.APNs.Production = true
	s := NewPushService(disabledFCM{}, &capturingAPNs{sent: make(chan string, 1)}, &fakeTokenRepo{tokens: []models.PushToken{{Token: "secret", TokenType: models.PushTokenTypeAPNsVoIP, Platform: "ios"}}}, fakeUsers{}, nil, nil, cfg, nil, logger)
	rung := make(chan []string, 1)
	s.NotifyCall("user", "secret", models.P2PCallTypeVoice, "secret", "secret", func(d []string) { rung <- d })
	awaitRung(t, rung)
	a := &s.(*pushService).apnsLogs
	a.result("user", "alert", errors.New("https://secret"))
	a.result("user", "voip_cancel", apns.ErrTokenUnregistered)
	a.skip("user", "voip", "no_voip_token")
	if len(logger.logs) != 3 || strings.Contains(fmt.Sprint(logger.logs), "secret") {
		t.Fatalf("unexpected logs %v", logger.logs)
	}
	for i, result := range []string{"failed", "rejected", "skipped"} {
		row := logger.logs[i]
		if row.category != models.LogCategoryAPNs || *row.userID != "user" || row.metadata["environment"] != "production" || row.metadata["outcome"] != result {
			t.Errorf("unexpected row %v", row)
		}
	}
}

func TestMediaBudgetDoesNotConsumeErrorOrCrashCapacity(t *testing.T) {
	logger := &fakeClientErrorLogger{}
	now := time.Now()
	s := newClientErrorService(logger, func() time.Time { return now })
	user := "one"
	s.Record([]ClientErrorReport{{Event: "callkit.incoming.accepted"}}, &user)
	if len(logger.logs) != 0 {
		t.Fatal("old clients must not create successful CallKit rows")
	}
	code := 0
	for minute := 0; minute <= MediaReportsPerDay/MediaReportsPerMinute; minute++ {
		for i := 0; i <= MediaReportsPerMinute; i++ {
			code++
			s.Record([]ClientErrorReport{{Event: "video.camera.failed", Code: code}}, &user)
		}
		if minute == 0 && len(logger.logs) != MediaReportsPerMinute {
			t.Fatalf("first minute: %d", len(logger.logs))
		}
		now = now.Add(time.Minute)
	}
	if len(logger.logs) != MediaReportsPerDay {
		t.Fatalf("media rows: %d", len(logger.logs))
	}
	s.Record([]ClientErrorReport{{Message: "ordinary"}, {Kind: "render", Message: "crash"}}, &user)
	if len(logger.logs) != MediaReportsPerDay+2 {
		t.Fatal("media used the error or crash budget")
	}
}

func TestAPNsIgnoresSuccessAndReservesTransportFailures(t *testing.T) {
	logger := &fakeClientErrorLogger{}
	a := apnsLogs{logger: logger}
	for _, kind := range []string{"voip", "alert", "background", "voip_cancel"} {
		a.result("user", kind, nil)
	}
	if len(logger.logs) != 0 {
		t.Fatal("successful delivery logged")
	}
	for i := 0; i < 100; i++ {
		a.skip("user", "voip", "no_voip_token")
	}
	a.result("user", "alert", apns.ErrTokenUnregistered)
	if len(logger.logs) != 6 || logger.logs[5].metadata["outcome"] != "rejected" {
		t.Fatalf("unexpected rows: %v", logger.logs)
	}
}

func TestAPNsNoRegistrationDoesNotWarn(t *testing.T) {
	logger := &fakeClientErrorLogger{}
	s := NewPushService(disabledFCM{}, &capturingAPNs{sent: make(chan string, 1)}, &fakeTokenRepo{}, fakeUsers{}, nil, nil, testPushConfig(0), nil, logger)
	rung := make(chan []string, 1)
	s.NotifyCall("user", "name", models.P2PCallTypeVoice, "call", "caller", func(d []string) { rung <- d })
	awaitRung(t, rung)
	if len(logger.logs) != 0 {
		t.Fatalf("unexpected APNs diagnostic: %v", logger.logs)
	}
}
