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

const callC1 = "7e60f52f-5988-4271-98cb-42ff4056fe0c"

func alive(h *P2PAliveHandler, body string) *httptest.ResponseRecorder {
	return aliveFor(h, callC1, body)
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
			if rec := aliveFor(h, callN(call), `{"key":"k"}`); rec.Code != http.StatusNoContent {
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
		aliveFor(h, callN(1), `{"key":"k"}`)
	}
	if rec := aliveFor(h, callN(1), `{"key":"k"}`); rec.Code != http.StatusTooManyRequests {
		t.Errorf("31st keep-alive of one call got %d, want 429", rec.Code)
	}
	if rec := aliveFor(h, callN(2), `{"key":"k"}`); rec.Code != http.StatusNoContent {
		t.Errorf("another call behind the same address got %d, want 204", rec.Code)
	}
}

func TestP2PAlive(t *testing.T) {
	keeper := &recordingKeeper{}
	h := NewP2PAliveHandler(keeper, nil, nil)

	if rec := alive(h, `{"key":"k"}`); rec.Code != http.StatusNoContent {
		t.Fatalf("status %d, want 204", rec.Code)
	}
	if keeper.callID != callC1 || keeper.key != "k" {
		t.Errorf("kept %q alive with %q", keeper.callID, keeper.key)
	}
	for _, bad := range []string{``, `{}`, `{"key":""}`, `not json`} {
		if rec := alive(h, bad); rec.Code != http.StatusBadRequest {
			t.Errorf("body %q: status %d, want 400", bad, rec.Code)
		}
	}
}

func callN(n int) string { return fmt.Sprintf("7e60f52f-5988-4271-98cb-%012d", n) }

// Review 2026-12-09: the path id went into the per-call limiter before anything checked it — a
// megabyte of made-up id per request, kept for a minute or more, 600 times a minute per address.
func TestP2PAlive_AnIdThatIsNoCallNeverReachesTheLimiterOrTheService(t *testing.T) {
	keeper := &recordingKeeper{}
	callLimiter := ratelimit.NewMessageRateLimiter(1, time.Minute, 10*time.Second)
	h := NewP2PAliveHandler(keeper, callLimiter, nil)

	for _, id := range []string{"c1", strings.Repeat("a", 4096), "7e60f52f598842719" + "8cb42ff4056fe0c00000"} {
		for i := 0; i < 3; i++ {
			if rec := aliveFor(h, id, `{"key":"k"}`); rec.Code != http.StatusNoContent {
				t.Fatalf("id %.20q…: status %d, want the usual 204", id, rec.Code)
			}
		}
	}
	if keeper.callID != "" {
		t.Errorf("the service was asked about %q", keeper.callID)
	}
	// One slot per call: had a junk id taken it, a real call with the same limiter would still pass,
	// so check the limiter directly — it must not know the junk ids.
	if !callLimiter.Allow("call:c1") {
		t.Error("a junk id took a slot in the per-call limiter")
	}
}
