package ws

import "testing"

func TestCallAuthSession(t *testing.T) {
	c := &Client{sessionID: "socket", authSessionID: "login"}
	h := &Hub{clients: map[string]map[*Client]bool{"user": {c: true}}}
	if h.CallAuthSession("other", "socket") != "" || h.CallAuthSession("user", "unknown") != "" {
		t.Fatal("unrelated socket matched")
	}
	h.RetagAuthSession("user", "login", "new")
	if h.CallAuthSession("user", "socket") != "new" {
		t.Fatal("expected current authenticated session")
	}
}

func TestSendToSocket(t *testing.T) {
	owner := &Client{sessionID: "socket", instanceID: "app", send: make(chan []byte, 4)}
	old := &Client{sessionID: "stale", instanceID: "app", send: make(chan []byte, 4)}
	h := &Hub{clients: map[string]map[*Client]bool{"user": {owner: true, old: true}}}
	for _, id := range []string{"", "unknown", "socket"} {
		h.SendToSocket("user", id, Event{Op: OpSoundboardPlay})
	}
	h.SendToSocket("other", "socket", Event{Op: OpSoundboardPlay})
	if len(owner.send) != 1 || len(old.send) != 0 {
		t.Fatalf("owner=%d, stale=%d", len(owner.send), len(old.send))
	}
}
