package ws

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/akinalp/mqvi/models"
)

// staleNameToken was issued before the account was renamed; the access token outlives a rename by
// up to its TTL.
type staleNameToken struct{}

func (staleNameToken) ValidateAccessToken(string) (*models.TokenClaims, error) {
	return &models.TokenClaims{UserID: "u1", Username: "old_name"}, nil
}

func (staleNameToken) ValidateSession(context.Context, *models.TokenClaims) error { return nil }

type renamedUser struct{}

func (renamedUser) GetByID(context.Context, string) (*models.User, error) {
	display, avatar := "New Name", "/api/files/avatars/u1/new.png"
	return &models.User{ID: "u1", Username: "new_name", DisplayName: &display, AvatarURL: &avatar}, nil
}

// Typing and voice events carry the profile cached here, so it must be the account's current one —
// a reconnect after a rename used to bring the old username back from the token.
func TestHandleConnection_CachesTheProfileFromTheAccountNotTheToken(t *testing.T) {
	h := NewHub()
	h.register = make(chan *Client, 1)
	h.unregister = make(chan *Client, 1)
	handler := &Handler{hub: h, tokenValidator: staleNameToken{}, userInfoProvider: renamedUser{}, urlSigner: plainSigner{}}
	server := httptest.NewServer(http.HandlerFunc(handler.HandleConnection))
	defer server.Close()

	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"?token=test", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	select {
	case client := <-h.register:
		defer client.markClosed()
	case <-time.After(2 * time.Second):
		t.Fatal("client was not registered")
	}

	want := cachedUserInfo{Username: "new_name", DisplayName: "New Name", AvatarURL: "/api/files/avatars/u1/new.png"}
	if got := h.getUserInfo("u1"); got != want {
		t.Fatalf("cached %+v, want %+v", got, want)
	}
}

// renamedWhileConnecting answers with the profile as it was, and the account is renamed right after the read.
type renamedWhileConnecting struct{ hub *Hub }

func (r renamedWhileConnecting) GetByID(context.Context, string) (*models.User, error) {
	defer r.hub.SetUserInfo("u1", "newest_name", "Newest", "")
	return &models.User{ID: "u1", Username: "old_name"}, nil
}

func TestHandleConnection_KeepsAProfileChangedWhileItConnected(t *testing.T) {
	h := NewHub()
	h.register = make(chan *Client, 1)
	h.unregister = make(chan *Client, 1)
	handler := &Handler{hub: h, tokenValidator: staleNameToken{}, userInfoProvider: renamedWhileConnecting{h}, urlSigner: plainSigner{}}
	server := httptest.NewServer(http.HandlerFunc(handler.HandleConnection))
	defer server.Close()

	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"?token=test", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	select {
	case client := <-h.register:
		defer client.markClosed()
	case <-time.After(2 * time.Second):
		t.Fatal("client was not registered")
	}

	if got := h.typingUser("u1"); got.Username != "newest_name" || got.DisplayName != "Newest" {
		t.Fatalf("cached %+v, want the name given while it connected", got)
	}
}

// movedWhileConnecting answers with the servers as they were; right after the read the user is kicked from one and
// joins another.
type movedWhileConnecting struct{ hub *Hub }

func (m movedWhileConnecting) GetUserServers(context.Context, string) ([]models.ServerListItem, error) {
	defer m.hub.AddClientServerID("u1", "joined")
	defer m.hub.RemoveClientServerID("u1", "kicked")
	return []models.ServerListItem{{ID: "kept"}, {ID: "kicked"}}, nil
}

func TestHandleConnection_FollowsAServerLeftOrJoinedWhileItConnected(t *testing.T) {
	h := NewHub()
	h.register = make(chan *Client, 1)
	h.unregister = make(chan *Client, 1)
	handler := &Handler{hub: h, tokenValidator: staleNameToken{}, serverListProvider: movedWhileConnecting{h}, urlSigner: plainSigner{}}
	server := httptest.NewServer(http.HandlerFunc(handler.HandleConnection))
	defer server.Close()

	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"?token=test", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	var client *Client
	select {
	case client = <-h.register:
		defer client.markClosed()
	case <-time.After(2 * time.Second):
		t.Fatal("client was not registered")
	}
	h.addClient(client)

	h.mu.RLock()
	defer h.mu.RUnlock()
	for id, want := range map[string]bool{"kept": true, "kicked": false, "joined": true} {
		if got := h.serverClients[id][client]; got != want {
			t.Errorf("hears %s: %v, want %v", id, got, want)
		}
	}
}
