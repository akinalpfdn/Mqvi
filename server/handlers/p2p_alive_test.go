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

type recordingKeeper struct{ callID, key string }

func (r *recordingKeeper) KeepCallAlive(callID, key string) error {
	r.callID, r.key = callID, key
	return nil
}

func alive(h *P2PAliveHandler, body string) *httptest.ResponseRecorder {
	return aliveFor(h, "c1", body)
}

// Every request comes from httptest's one RemoteAddr, as callers behind one CGNAT address do.
func aliveFor(h *P2PAliveHandler, callID, body string) *httptest.ResponseRecorder {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/calls/{id}/alive", h.Alive)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/calls/"+callID+"/alive", strings.NewReader(body)))
	return rec
}

// Review 2026-12-09: a 60/min per-IP cap hung up every background call behind one address once
// more than five were running (12 keep-alives a minute each, and a 30 s cooldown > the 20 s window).
func TestP2PAlive_CallsBehindOneAddressDoNotStarveEachOther(t *testing.T) {
	h := NewP2PAliveHandler(&recordingKeeper{},
		ratelimit.NewMessageRateLimiter(30, time.Minute, 10*time.Second),
		ratelimit.NewMessageRateLimiter(600, time.Minute, 10*time.Second))

	for minute := 0; minute < 12; minute++ { // a minute's keep-alives of 20 calls, interleaved
		for call := 0; call < 20; call++ {
			if rec := aliveFor(h, fmt.Sprintf("call-%d", call), `{"key":"k"}`); rec.Code != http.StatusNoContent {
				t.Fatalf("call-%d refused with %d after %d rounds", call, rec.Code, minute)
			}
		}
	}
}

func TestP2PAlive_AFloodingCallIsLimitedAlone(t *testing.T) {
	h := NewP2PAliveHandler(&recordingKeeper{},
		ratelimit.NewMessageRateLimiter(30, time.Minute, 10*time.Second),
		ratelimit.NewMessageRateLimiter(600, time.Minute, 10*time.Second))

	for i := 0; i < 30; i++ {
		aliveFor(h, "noisy", `{"key":"k"}`)
	}
	if rec := aliveFor(h, "noisy", `{"key":"k"}`); rec.Code != http.StatusTooManyRequests {
		t.Errorf("31st keep-alive of one call got %d, want 429", rec.Code)
	}
	if rec := aliveFor(h, "quiet", `{"key":"k"}`); rec.Code != http.StatusNoContent {
		t.Errorf("another call behind the same address got %d, want 204", rec.Code)
	}
}

func TestP2PAlive(t *testing.T) {
	keeper := &recordingKeeper{}
	h := NewP2PAliveHandler(keeper, nil, nil)

	if rec := alive(h, `{"key":"k"}`); rec.Code != http.StatusNoContent {
		t.Fatalf("status %d, want 204", rec.Code)
	}
	if keeper.callID != "c1" || keeper.key != "k" {
		t.Errorf("kept %q alive with %q", keeper.callID, keeper.key)
	}
	for _, bad := range []string{``, `{}`, `{"key":""}`, `not json`} {
		if rec := alive(h, bad); rec.Code != http.StatusBadRequest {
			t.Errorf("body %q: status %d, want 400", bad, rec.Code)
		}
	}
}
