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
		if err := json.Unmarshal(<-c.send, &event); err != nil || event.Op != "group_dm_sync" || event.Data != nil {
			t.Fatalf("bad refresh: %+v %v", event, err)
		}
	}
	if len(legacy.send)+len(stranger.send)+len(revoked.send) != 0 {
		t.Fatal("sent sync outside supported audience")
	}
	h.BroadcastToUsers([]string{"a"}, Event{Op: OpDMMessageCreate})
	if len(legacy.send) != 1 {
		t.Fatal("legacy client lost direct events")
	}
}
