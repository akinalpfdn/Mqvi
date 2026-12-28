package handlers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ratelimit"
)

type recordingKeeper struct {
	callID, key string
	err         error
}

func (r *recordingKeeper) KeepCallAlive(callID, key string) error {
	r.callID, r.key = callID, key
	return r.err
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

// Many callers share one CGNAT or office address: 20 calls' keep-alives for a minute stay under the
// per-IP ceiling (Review 2026-12-09: a 60/min per-IP cap hung up the sixth call behind one address).
func TestP2PAlive_CallsBehindOneAddressDoNotStarveEachOther(t *testing.T) {
	h := NewP2PAliveHandler(&recordingKeeper{}, ratelimit.NewMessageRateLimiter(600, time.Minute, 5*time.Second))

	for round := 0; round < 12; round++ {
		for call := 0; call < 20; call++ {
			if rec := aliveFor(h, callN(call), `{"key":"k"}`); rec.Code != http.StatusNoContent {
				t.Fatalf("call %d refused with %d after %d rounds", call, rec.Code, round)
			}
		}
	}
}

// No per-call cap (Review 2026-12-09): both sides share the call id, and anyone who knew it could
// have used the cap up with wrong keys and hung the call up.
func TestP2PAlive_OneCallIsNeverCappedOnItsOwn(t *testing.T) {
	h := NewP2PAliveHandler(&recordingKeeper{}, nil)
	for i := 0; i < 200; i++ {
		if rec := aliveFor(h, callN(1), `{"key":"wrong"}`); rec.Code != http.StatusNoContent {
			t.Fatalf("request %d on one call id got %d", i, rec.Code)
		}
	}
}

func TestP2PAlive_OnlyAMovedCallIsRefused(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want int
	}{
		{nil, http.StatusNoContent},
		{fmt.Errorf("%w: no such call", pkg.ErrNotFound), http.StatusNoContent},
		{pkg.ErrUnauthorized, http.StatusNoContent},
		{fmt.Errorf("%w: moved", pkg.ErrForbidden), http.StatusForbidden},
	} {
		if rec := alive(NewP2PAliveHandler(&recordingKeeper{err: tc.err}, nil), `{"key":"k"}`); rec.Code != tc.want {
			t.Errorf("%v: got %d, want %d", tc.err, rec.Code, tc.want)
		}
	}
}

func callN(n int) string { return fmt.Sprintf("7e60f52f-5988-4271-98cb-%012d", n) }

// Review 2026-12-09: the path id went into a limiter before anything checked it — a
// megabyte of made-up id per request, kept for a minute or more, 600 times a minute per address.
func TestP2PAlive_AnIdThatIsNoCallNeverReachesTheLimiterOrTheService(t *testing.T) {
	keeper := &recordingKeeper{}
	ipLimiter := ratelimit.NewMessageRateLimiter(1, time.Minute, 10*time.Second)
	h := NewP2PAliveHandler(keeper, ipLimiter)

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
	// The limiter allows one request: had a junk id reached it, this address would be refused now.
	if rec := alive(h, `{"key":"k"}`); rec.Code != http.StatusNoContent {
		t.Errorf("a real call was refused (%d): junk ids reached the limiter", rec.Code)
	}
}
