package ws

import (
	"encoding/json"
	"testing"
)

func TestGroupDMSyncOnlyReachesCapableAudience(t *testing.T) {
	h := newHub()
	phone := join(h, "a", nil, nil)
	desktop := join(h, "a", nil, nil)
	legacy := join(h, "a", nil, nil)
	revoked := join(h, "b", nil, nil)
	stranger := join(h, "c", nil, nil)
	phone.groupDMs, desktop.groupDMs, revoked.groupDMs, stranger.groupDMs = true, true, true, true
	revoked.authRevoked = true
	h.BroadcastToUsers([]string{"a", "b", "a"}, Event{Op: OpGroupDMSync})
	for _, c := range []*Client{phone, desktop} {
		if len(c.send) != 1 {
			t.Fatalf("expected one refresh, got %d", len(c.send))
		}
		var event Event
		if err := json.Unmarshal((<-c.send).data, &event); err != nil || event.Op != "group_dm_sync" || event.Data != nil {
			t.Fatalf("bad refresh: %+v %v", event, err)
		}
	}
	if len(legacy.send)+len(stranger.send)+len(revoked.send) != 0 {
		t.Fatal("sent sync outside supported audience")
	}
	h.BroadcastToUsers([]string{"a", "b"}, Event{Op: OpGroupDMChanged, Data: "group"})
	if len(phone.send) != 1 || len(desktop.send) != 1 || len(legacy.send)+len(stranger.send)+len(revoked.send) != 0 {
		t.Fatal("message update outside audience")
	}
	h.BroadcastToUsers([]string{"a"}, Event{Op: OpDMMessageCreate})
	if len(legacy.send) != 1 {
		t.Fatal("legacy client lost direct events")
	}
}

func TestGroupCallSocketAndAudience(t *testing.T) {
	h := newHub()
	app := join(h, "user", nil, nil)
	app.groupCalls, app.instanceID, app.deviceID, app.authSessionID, app.sessionID = true, "app", "phone", "login", "socket"
	legacy := join(h, "user", nil, nil)
	legacy.groupDMs = true
	revoked := join(h, "user", nil, nil)
	revoked.groupCalls, revoked.authRevoked = true, true
	if got, device := h.GroupCallSocket("user", "socket", "login"); got != "app" || device != "phone" {
		t.Fatal("wrong owner")
	}
	if got, _ := h.GroupCallSocket("user", "socket", "another"); got != "" {
		t.Fatal("cross-login")
	}
	h.BroadcastToUsers([]string{"user"}, Event{Op: OpGroupCallChanged, Data: "group"})
	if len(app.send) != 1 || len(legacy.send)+len(revoked.send) != 0 {
		t.Fatal("wrong group call recipients")
	}
	app.authRevoked = true
	if got, _ := h.GroupCallSocket("user", "", ""); got != "" {
		t.Fatal("revoked socket eligible")
	}
}
