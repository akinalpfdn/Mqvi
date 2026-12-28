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
	owner := &Client{sessionID: "socket", instanceID: "app", send: make(chan queuedFrame, 4)}
	old := &Client{sessionID: "stale", instanceID: "app", send: make(chan queuedFrame, 4)}
	h := &Hub{clients: map[string]map[*Client]bool{"user": {owner: true, old: true}}}
	for _, id := range []string{"", "unknown", "socket"} {
		h.SendToSocket("user", id, Event{Op: OpSoundboardPlay})
	}
	h.SendToSocket("other", "socket", Event{Op: OpSoundboardPlay})
	if len(owner.send) != 1 || len(old.send) != 0 {
		t.Fatalf("owner=%d, stale=%d", len(owner.send), len(old.send))
	}
}

func TestCallRetagAfterSocketUpdate(t *testing.T) {
	c := &Client{sessionID: "socket", authSessionID: "old"}
	h := &Hub{clients: map[string]map[*Client]bool{"user": {c: true}}}
	var retags int
	h.OnAuthSessionRetag(func(user, from, to string) {
		if user != "user" || from != "old" || to != "new" || h.CallAuthSession(user, "socket") != to {
			t.Fatal("call owner notified before socket rotation")
		}
		retags++
	})
	h.RetagAuthSession("user", "old", "new")
	if retags != 1 {
		t.Fatal("call rotation must finish before the password response")
	}
}

func TestCallRevocationWithoutSocket(t *testing.T) {
	h := NewHub()
	var signals int
	h.OnAuthSessionsRevoked(func(user string, revoked func(string) bool) {
		signals++
		if user != "owner" || !revoked("old") || revoked("kept") {
			t.Fatal("wrong session filter")
		}
	})
	h.RevokeAuthSessions("owner", []string{"old"})
	h.RevokeAuthSessionsExcept("owner", "kept")
	if signals != 2 {
		t.Fatal("socketless owner was skipped")
	}
}

func TestCallRevocationClosesAdmissionBeforeSocketFlush(t *testing.T) {
	h := NewHub()
	c := revocableClient(h, "owner", "old")
	c.sessionID = "socket"
	h.OnAuthSessionsRevoked(func(user string, revoked func(string) bool) {
		if h.CallAuthSession(user, "socket") != "" {
			t.Error("revoked socket still authorized")
		}
	})
	h.RevokeAuthSessions("owner", []string{"old"})
	unregistered(h, 1)
}

func TestCallSocketNamesTheDeviceOfThatLoginOnly(t *testing.T) {
	h := NewHub()
	h.clients["user"] = map[*Client]bool{
		{sessionID: "live", authSessionID: "login", instanceID: "app", deviceID: "device"}:                    true,
		{sessionID: "revoked", authSessionID: "login", instanceID: "app2", deviceID: "d2", authRevoked: true}: true,
		{sessionID: "bare", instanceID: "app3", deviceID: "d3"}:                                               true,
	}
	for _, tc := range []struct{ user, socket, login, app, device string }{
		{"user", "live", "login", "app", "device"},
		{"user", "live", "other-login", "", ""},
		{"user", "", "login", "", ""},
		{"user", "revoked", "login", "", ""},
		{"user", "bare", "", "", ""},
		{"other", "live", "login", "", ""},
	} {
		if app, device := h.CallSocket(tc.user, tc.socket, tc.login); app != tc.app || device != tc.device {
			t.Errorf("%+v: got %q %q", tc, app, device)
		}
	}
}
