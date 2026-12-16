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
