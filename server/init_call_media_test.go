package main

import (
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/crypto"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

func TestInitCallMedia(t *testing.T) {
	f := dbtest.New(t)
	repos := initRepositories(f.DB, 1<<30)
	grace := 20 * time.Second
	key := make([]byte, 32)
	encrypted, err := crypto.Encrypt("test-credential", key)
	if err != nil {
		t.Fatal(err)
	}
	check := func(label string, enabled bool) {
		t.Helper()
		rooms, actions, err := initCallMedia(repos, grace, key)
		calls := services.NewP2PCallService(nil, nil, nil, nil, grace, rooms, nil, nil, actions)
		groups := services.NewGroupCalls(f.DB, calls, nil, nil)
		if (err == nil) != enabled || (rooms != nil) != enabled || groups.Enabled() != enabled || (actions != nil) != (enabled && grace > 0) {
			t.Fatalf("%s: DM rooms=%t group calls=%t ring actions=%t err=%v", label, rooms != nil, groups.Enabled(), actions != nil, err)
		}
	}
	check("empty fleet", false)
	for _, platform := range []bool{false, true} {
		inst := &models.LiveKitInstance{URL: "wss://private.invalid", APIKey: encrypted, APISecret: encrypted, IsPlatformManaged: platform}
		if platform {
			inst.URL = "wss://platform.invalid"
		}
		if err := repos.LiveKit.Create(t.Context(), inst); err != nil {
			t.Fatal(err)
		}
		if !platform {
			check("private instance only", false)
		}
	}
	check("existing platform without opt-in", true)
	key[0]++
	check("unreadable platform credentials", false)
	key[0]--
	grace = 0
	check("no background answer window", true)
}
