package handlers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/pkg/ratelimit"
)

// attackerAddr is a client connecting straight to the server, with no proxy in between.
const attackerAddr = "203.0.113.9:40000"

// spoofed sends a request whose forwarding headers claim a new address every time.
func spoofed(handler http.HandlerFunc, method, pattern, path, body string, attempt int) int {
	mux := http.NewServeMux()
	mux.HandleFunc(method+" "+pattern, handler)
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.RemoteAddr = attackerAddr
	req.Header.Set("X-Forwarded-For", fmt.Sprintf("198.51.100.%d", attempt))
	req.Header.Set("X-Real-IP", fmt.Sprintf("192.0.2.%d", attempt))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec.Code
}

// A client that writes its own X-Forwarded-For must not get a fresh rate-limit bucket per request:
// every per-IP limit (login brute force, password reset, registration spam) hangs on this.
func TestAuthLimits_ShouldHoldWhenTheClientForgesForwardingHeaders(t *testing.T) {
	const limit = 3
	newLimiter := func() *ratelimit.LoginRateLimiter {
		l := ratelimit.NewLoginRateLimiter(limit, time.Minute)
		t.Cleanup(l.Stop)
		return l
	}
	endpoints := []struct {
		name    string
		path    string
		handler func(*AuthHandler) http.HandlerFunc
		build   func(l *ratelimit.LoginRateLimiter) *AuthHandler
	}{
		{"login", "/api/auth/login", func(h *AuthHandler) http.HandlerFunc { return h.Login },
			func(l *ratelimit.LoginRateLimiter) *AuthHandler {
				return NewAuthHandler(nil, l, nil, nil, nil, nil, 0, nil)
			}},
		{"restore", "/api/auth/restore", func(h *AuthHandler) http.HandlerFunc { return h.RestoreAccount },
			func(l *ratelimit.LoginRateLimiter) *AuthHandler {
				return NewAuthHandler(nil, l, nil, nil, nil, nil, 0, nil)
			}},
		{"register", "/api/auth/register", func(h *AuthHandler) http.HandlerFunc { return h.Register },
			func(l *ratelimit.LoginRateLimiter) *AuthHandler {
				return NewAuthHandler(nil, nil, l, nil, nil, nil, 0, nil)
			}},
		{"forgot password", "/api/auth/forgot-password", func(h *AuthHandler) http.HandlerFunc { return h.ForgotPassword },
			func(l *ratelimit.LoginRateLimiter) *AuthHandler {
				return NewAuthHandler(nil, nil, nil, l, nil, nil, 0, nil)
			}},
		{"reset password", "/api/auth/reset-password", func(h *AuthHandler) http.HandlerFunc { return h.ResetPassword },
			func(l *ratelimit.LoginRateLimiter) *AuthHandler {
				return NewAuthHandler(nil, nil, nil, nil, l, nil, 0, nil)
			}},
	}
	for _, ep := range endpoints {
		t.Run(ep.name, func(t *testing.T) {
			h := ep.build(newLimiter())
			// A malformed body stops each handler right after its limiter, before any service call.
			for i := 1; i <= limit; i++ {
				if code := spoofed(ep.handler(h), http.MethodPost, ep.path, ep.path, "not json", i); code == http.StatusTooManyRequests {
					t.Fatalf("attempt %d limited early", i)
				}
			}
			if code := spoofed(ep.handler(h), http.MethodPost, ep.path, ep.path, "not json", limit+1); code != http.StatusTooManyRequests {
				t.Fatalf("attempt %d with a forged address got %d, want 429", limit+1, code)
			}
		})
	}
}

func TestCallKeyLimits_ShouldHoldWhenTheClientForgesForwardingHeaders(t *testing.T) {
	t.Run("hangup", func(t *testing.T) {
		h := NewP2PHangupHandler(&recordingEnder{}, ratelimit.NewMessageRateLimiter(2, time.Minute, time.Minute))
		path := "/api/calls/" + callC1 + "/hangup"
		spoofed(h.Hangup, http.MethodPost, "/api/calls/{id}/hangup", path, `{"key":"k"}`, 1)
		spoofed(h.Hangup, http.MethodPost, "/api/calls/{id}/hangup", path, `{"key":"k"}`, 2)
		if code := spoofed(h.Hangup, http.MethodPost, "/api/calls/{id}/hangup", path, `{"key":"k"}`, 3); code != http.StatusTooManyRequests {
			t.Fatalf("third forged hangup got %d, want 429", code)
		}
	})
	t.Run("alive", func(t *testing.T) {
		h := NewP2PAliveHandler(&recordingKeeper{}, ratelimit.NewMessageRateLimiter(2, time.Minute, time.Minute))
		path := "/api/calls/" + callC1 + "/alive"
		spoofed(h.Alive, http.MethodPost, "/api/calls/{id}/alive", path, `{"key":"k"}`, 1)
		spoofed(h.Alive, http.MethodPost, "/api/calls/{id}/alive", path, `{"key":"k"}`, 2)
		if code := spoofed(h.Alive, http.MethodPost, "/api/calls/{id}/alive", path, `{"key":"k"}`, 3); code != http.StatusTooManyRequests {
			t.Fatalf("third forged keep-alive got %d, want 429", code)
		}
	})
}

func TestClientErrorLimit_ShouldHoldWhenTheClientForgesForwardingHeaders(t *testing.T) {
	h := NewClientErrorHandler(&fakeClientErrorRecorder{}, ratelimit.NewMessageRateLimiter(2, time.Minute, time.Minute), nil, nil)
	body := `{"errors":[{"message":"boom","platform":"android"}]}`
	spoofed(h.Report, http.MethodPost, "/api/client-errors", "/api/client-errors", body, 1)
	spoofed(h.Report, http.MethodPost, "/api/client-errors", "/api/client-errors", body, 2)
	if code := spoofed(h.Report, http.MethodPost, "/api/client-errors", "/api/client-errors", body, 3); code != http.StatusTooManyRequests {
		t.Fatalf("third forged report got %d, want 429", code)
	}
}

// The address stored on a session is what the devices screen shows and geolocates.
func TestClientInfo_ShouldRecordTheConnectingAddressNotAForgedOne(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
	req.RemoteAddr = attackerAddr
	req.Header.Set("X-Forwarded-For", "198.51.100.1")
	if got := clientInfo(req).IP; got != "203.0.113.9" {
		t.Fatalf("session IP %q, want the connecting address 203.0.113.9", got)
	}
}
