package services

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"
)

// The author of a new message and the other side of a DM are full account rows. Their e-mail went to everybody who got
// the event.
func TestNewMessagesAndDMs_ShouldNotCarryTheOthersPrivateAccount(t *testing.T) {
	f, ctx := newAnnounceFixture(t, func() {}), context.Background()
	f.User("carol")
	if _, err := f.DB.Exec(`UPDATE users SET email = id || '@secret.example', wallpaper_url = 'secret-wallpaper',
		language = 'secret-lang', dm_privacy = 'secret-privacy', pref_status = 'secret-status'`); err != nil {
		t.Fatal(err)
	}
	f.dms.friendChecker = yesFriends{friends: true}

	if _, _, err := f.messages.Create(ctx, f.channel, "alice", &models.CreateMessageRequest{Content: "hi"}, nil); err != nil {
		t.Fatalf("channel message: %v", err)
	}
	if _, _, err := f.dms.SendMessage(ctx, "alice", f.dm, &models.CreateDMMessageRequest{Content: "hi"}, nil); err != nil {
		t.Fatalf("DM: %v", err)
	}
	if err := f.dms.CreateCallLog(ctx, "alice", "bob", models.CallMeta{CallerID: "alice"}); err != nil {
		t.Fatalf("call log: %v", err)
	}
	existing, err := f.dms.GetOrCreateChannel(ctx, "bob", "alice")
	if err != nil {
		t.Fatalf("open an existing DM: %v", err)
	}
	created, err := f.dms.GetOrCreateChannel(ctx, "alice", "carol")
	if err != nil {
		t.Fatalf("open a new DM: %v", err)
	}

	sent := map[string]any{"existing DM": existing, "new DM": created}
	for user, ops := range map[string][]string{
		"bob": {ws.OpMessageCreate, ws.OpDMMessageCreate}, "carol": {ws.OpDMChannelCreate},
	} {
		for _, op := range ops {
			events := f.hub.eventsFor(user, op)
			if len(events) == 0 {
				t.Fatalf("%s got no %s", user, op)
			}
			sent[op] = events
		}
	}
	for what, body := range sent {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(raw), "secret") {
			t.Errorf("%s carries the account's private fields: %s", what, raw)
		}
		if !strings.Contains(string(raw), `"username":"user_`) {
			t.Errorf("%s lost the public ones: %s", what, raw)
		}
	}
}
