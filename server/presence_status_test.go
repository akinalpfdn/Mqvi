package main

import (
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"golang.org/x/crypto/bcrypt"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/geoip"
	"github.com/akinalp/mqvi/pkg/password"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
	"github.com/akinalp/mqvi/ws"
)

// quietVoice and quietCalls stand in for what registerHubCallbacks touches without any call going on.
type quietVoice struct{ services.VoiceService }

func (quietVoice) SetOnJoined(func(userID, serverID string)) {}
func (quietVoice) UpdateActivity(string, string)             {}

type quietCalls struct{ callLifecycle }

func (quietCalls) RetagCallSession(string, string, string)      {}
func (quietCalls) RevokeCallSessions(string, func(string) bool) {}
func (quietCalls) HandleSessionDisconnect(string, string, bool) {}

const accountPassword = "correct-horse-battery"

// presenceHarness is one account on the real database, hub, socket handler and auth service: the
// stored status is a matter between all four.
type presenceHarness struct {
	t     *testing.T
	auth  services.AuthService
	users repository.UserRepository
	db    *sql.DB
	url   string
	uid   string
}

func newPresenceHarness(t *testing.T) *presenceHarness {
	t.Helper()
	fx := dbtest.New(t)
	users := repository.NewSQLiteUserRepo(fx.DB)
	hub := ws.NewHub()
	auth := services.NewAuthService(
		users, repository.NewSQLiteSessionRepo(fx.DB), &testutil.MockResetRepo{}, hub, &testutil.MockEmailSender{},
		password.NoopChecker{}, geoip.Noop{}, "test-jwt-secret-with-enough-length", make([]byte, 32), 15, 90, 24,
	)
	registerHubCallbacks(hub, users, nil, quietVoice{}, nil, quietCalls{}, nil, nil)
	go hub.Run()
	handler := ws.NewHandler(hub, auth, nil, nil, users, nil, nil, nil, nil)
	server := httptest.NewServer(http.HandlerFunc(handler.HandleConnection))
	t.Cleanup(func() {
		hub.Shutdown()
		server.Close()
	})

	hash, err := bcrypt.GenerateFromPassword([]byte(accountPassword), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}
	user := &models.User{Username: "alice", PasswordHash: string(hash), Status: models.UserStatusOffline}
	if err := users.Create(context.Background(), user); err != nil {
		t.Fatalf("create account: %v", err)
	}
	return &presenceHarness{t: t, auth: auth, users: users, db: fx.DB, url: "ws" + strings.TrimPrefix(server.URL, "http"), uid: user.ID}
}

func (h *presenceHarness) signIn() *services.AuthTokens {
	h.t.Helper()
	tokens, err := h.auth.Login(context.Background(), &models.LoginRequest{Username: "alice", Password: accountPassword}, models.ClientInfo{})
	if err != nil {
		h.t.Fatalf("login: %v", err)
	}
	return tokens
}

func (h *presenceHarness) signOut(tokens *services.AuthTokens) {
	h.t.Helper()
	if err := h.auth.Logout(context.Background(), tokens.RefreshToken); err != nil {
		h.t.Fatalf("logout: %v", err)
	}
}

func (h *presenceHarness) connect(tokens *services.AuthTokens) *websocket.Conn {
	h.t.Helper()
	conn, _, err := websocket.DefaultDialer.Dial(h.url+"?token="+tokens.AccessToken, nil)
	if err != nil {
		h.t.Fatalf("connect: %v", err)
	}
	h.t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func (h *presenceHarness) pick(status models.UserStatus) {
	h.t.Helper()
	if err := h.users.UpdatePrefStatus(context.Background(), h.uid, status); err != nil {
		h.t.Fatalf("pick %s: %v", status, err)
	}
}

func (h *presenceHarness) stored() models.UserStatus {
	h.t.Helper()
	user, err := h.users.GetByID(context.Background(), h.uid)
	if err != nil {
		h.t.Fatalf("load user: %v", err)
	}
	return user.Status
}

func (h *presenceHarness) expect(want models.UserStatus, when string) {
	h.t.Helper()
	if got := h.stored(); got != want {
		h.t.Fatalf("stored status is %q %s, want %q", got, when, want)
	}
}

// settles waits until the status stays at want: the hub reports a socket that came or went on its own time.
func (h *presenceHarness) settles(want models.UserStatus, when string) {
	h.t.Helper()
	const quiet = 400 * time.Millisecond // longer than the hub waits before closing a revoked socket
	deadline := time.Now().Add(5 * time.Second)
	since := time.Now()
	for time.Since(since) < quiet && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
		if h.stored() != want {
			since = time.Now()
		}
	}
	h.expect(want, when)
}

func TestStoredStatus_FollowsTheDeviceThatStaysConnected(t *testing.T) {
	for _, order := range []string{"socket closes first", "request comes first"} {
		for _, picked := range []models.UserStatus{models.UserStatusOnline, models.UserStatusDND} {
			t.Run(order+"/"+string(picked), func(t *testing.T) {
				h := newPresenceHarness(t)
				h.pick(picked)
				h.connect(h.signIn())
				phone := h.signIn()
				phoneSocket := h.connect(phone)
				h.settles(picked, "with both devices connected")

				if order == "socket closes first" {
					_ = phoneSocket.Close()
					h.settles(picked, "after the phone's socket closed")
				}
				h.signOut(phone)

				h.settles(picked, "after the phone signed out")
			})
		}
	}
}

func TestStoredStatus_GoesOfflineWithTheLastDevice(t *testing.T) {
	h := newPresenceHarness(t)
	only := h.signIn()
	h.connect(only)
	h.settles(models.UserStatusOnline, "while connected")

	h.signOut(only)

	h.settles(models.UserStatusOffline, "after the only device signed out")
}

func TestStoredStatus_IsOfflineUntilADeviceConnects(t *testing.T) {
	h := newPresenceHarness(t)
	registered, err := h.auth.Register(context.Background(), &models.CreateUserRequest{Username: "bob", Password: accountPassword}, models.ClientInfo{})
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	bob, err := h.users.GetByID(context.Background(), registered.User.ID)
	if err != nil {
		t.Fatalf("load the new account: %v", err)
	}
	if bob.Status != models.UserStatusOffline {
		t.Fatalf("stored status is %q after registering, want offline", bob.Status)
	}

	tokens := h.signIn()
	h.expect(models.UserStatusOffline, "after signing in")

	h.signOut(tokens)
	h.expect(models.UserStatusOffline, "after signing out")

	if err := h.users.SoftDelete(context.Background(), h.uid, false); err != nil {
		t.Fatalf("delete account: %v", err)
	}
	if _, err := h.auth.RestoreAccount(context.Background(), "alice", accountPassword, models.ClientInfo{}); err != nil {
		t.Fatalf("restore account: %v", err)
	}
	h.expect(models.UserStatusOffline, "after restoring the account")
}

func TestStoredStatus_NeverShowsAnInvisibleUserOnline(t *testing.T) {
	h := newPresenceHarness(t)
	h.connect(h.signIn())
	h.settles(models.UserStatusOnline, "while connected")
	h.pick(models.UserStatusOffline)
	if err := h.users.UpdateStatus(context.Background(), h.uid, models.UserStatusOffline); err != nil {
		t.Fatalf("go invisible: %v", err)
	}

	second := h.signIn()
	h.expect(models.UserStatusOffline, "after an invisible user signed in")

	h.signOut(second)
	h.expect(models.UserStatusOffline, "after an invisible user signed out")
}

func TestStoredStatus_KeepsAnInvisibleUserHiddenOnConnect(t *testing.T) {
	h := newPresenceHarness(t)
	h.pick(models.UserStatusOffline)

	h.connect(h.signIn())

	h.settles(models.UserStatusOffline, "after an invisible user signed in and connected")
}

func TestStoredStatus_KeepsAPickWhenAnotherDeviceSignsIn(t *testing.T) {
	h := newPresenceHarness(t)
	h.pick(models.UserStatusDND)
	h.connect(h.signIn())
	h.settles(models.UserStatusDND, "while connected")

	h.signIn()

	h.expect(models.UserStatusDND, "after a second device signed in")
}

func TestResetStoredStatuses_ShowsEveryoneOfflineAndKeepsTheirPick(t *testing.T) {
	for _, left := range []models.UserStatus{models.UserStatusOnline, models.UserStatusIdle, models.UserStatusDND} {
		t.Run(string(left), func(t *testing.T) {
			h := newPresenceHarness(t)
			h.pick(models.UserStatusDND)
			if err := h.users.UpdateStatus(context.Background(), h.uid, left); err != nil {
				t.Fatalf("leave %s behind: %v", left, err)
			}

			if _, err := resetStoredStatuses(context.Background(), h.db); err != nil {
				t.Fatalf("reset: %v", err)
			}

			h.expect(models.UserStatusOffline, "after a restart")
			user, err := h.users.GetByID(context.Background(), h.uid)
			if err != nil {
				t.Fatalf("load user: %v", err)
			}
			if user.PrefStatus != models.UserStatusDND {
				t.Fatalf("the user's pick is %q after a restart, want dnd", user.PrefStatus)
			}
		})
	}
}
