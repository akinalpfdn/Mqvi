package handlers

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
)

// passwordChecker accepts one username/password pair; everything else is a wrong password.
type passwordChecker struct {
	services.AuthService
	user, password string
}

func (p passwordChecker) check(username, password string) (*services.AuthTokens, error) {
	if username == p.user && password == p.password {
		return &services.AuthTokens{AccessToken: "a"}, nil
	}
	return nil, pkg.ErrUnauthorized
}

func (p passwordChecker) Login(_ context.Context, req *models.LoginRequest, _ models.ClientInfo) (*services.AuthTokens, error) {
	return p.check(req.Username, req.Password)
}

func (p passwordChecker) RestoreAccount(_ context.Context, username, password string, _ models.ClientInfo) (*services.AuthTokens, error) {
	return p.check(username, password)
}

func newLoginLimitedHandler(t *testing.T) *AuthHandler {
	l := ratelimit.NewLoginRateLimiter(5, time.Minute)
	t.Cleanup(l.Stop)
	checker := passwordChecker{user: "attacker", password: "own-password"}
	return NewAuthHandler(checker, l, nil, nil, nil, passthroughSigner{}, time.Hour, nil)
}

func postCredentials(h http.HandlerFunc, path, username, password string) int {
	body := fmt.Sprintf(`{"username":%q,"password":%q}`, username, password)
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.RemoteAddr = "203.0.113.9:40000"
	rec := httptest.NewRecorder()
	h(rec, req)
	return rec.Code
}

// Logging into an account of one's own between guesses used to wipe the IP's counter, which made
// the brute-force limit endless for anyone with an account.
func TestPasswordLimit_ShouldHoldWhenAnAttackerLogsIntoTheirOwnAccountBetweenGuesses(t *testing.T) {
	for _, ep := range []struct {
		name string
		path string
		fn   func(*AuthHandler) http.HandlerFunc
	}{
		{"login", "/api/auth/login", func(h *AuthHandler) http.HandlerFunc { return h.Login }},
		{"restore", "/api/auth/restore", func(h *AuthHandler) http.HandlerFunc { return h.RestoreAccount }},
	} {
		t.Run(ep.name, func(t *testing.T) {
			handle := ep.fn(newLoginLimitedHandler(t))
			// Five guesses at the victim, with the attacker's own login after every second one.
			for i, who := range []string{"victim", "victim", "attacker", "victim", "victim", "attacker", "victim"} {
				password := "guess"
				if who == "attacker" {
					password = "own-password"
				}
				if code := postCredentials(handle, ep.path, who, password); code == http.StatusTooManyRequests {
					t.Fatalf("request %d limited before five guesses", i+1)
				}
			}
			if code := postCredentials(handle, ep.path, "victim", "guess"); code != http.StatusTooManyRequests {
				t.Fatalf("sixth guess got %d, want 429: own logins reset the limit", code)
			}
		})
	}
}

// An office behind one address: everyone who types the right password must get in, however many.
func TestPasswordLimit_ShouldNotChargeCorrectPasswords(t *testing.T) {
	handle := newLoginLimitedHandler(t).Login
	for i := 0; i < 20; i++ {
		if code := postCredentials(handle, "/api/auth/login", "attacker", "own-password"); code != http.StatusOK {
			t.Fatalf("login %d from a shared address got %d", i+1, code)
		}
	}
}
