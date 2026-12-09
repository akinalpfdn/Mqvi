package handlers

import (
	"net/http"

	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/google/uuid"
)

// CallKeyKeeper keeps a call's grace window open for the side holding the key. ISP over
// P2PCallService.
type CallKeyKeeper interface {
	KeepCallAlive(callID, key string) error
}

// P2PAliveHandler serves POST /api/calls/{id}/alive: sent every few seconds by Android's native
// call engine while its page is in the background, where the page freezes and its socket dies
// with the media still running. There is no session; the per-call key is the credential.
//
// Limited per call (the path's id), not per IP: many callers share one address behind a mobile
// carrier's CGNAT or an office network, and a refused keep-alive hangs a call up. The per-IP
// limiter is a broad ceiling against floods of made-up call ids.
type P2PAliveHandler struct {
	calls       CallKeyKeeper
	callLimiter *ratelimit.MessageRateLimiter
	ipLimiter   *ratelimit.MessageRateLimiter
}

// uuidLength is the canonical form uuid.New().String() produces; uuid.Parse also accepts others.
const uuidLength = 36

func NewP2PAliveHandler(calls CallKeyKeeper, callLimiter, ipLimiter *ratelimit.MessageRateLimiter) *P2PAliveHandler {
	return &P2PAliveHandler{calls: calls, callLimiter: callLimiter, ipLimiter: ipLimiter}
}

func (h *P2PAliveHandler) Alive(w http.ResponseWriter, r *http.Request) {
	// Call ids are UUIDs. Anything else is no call, and must not reach the per-call limiter: there
	// it would be kept as a key for a minute or more, at up to the request line's size.
	callID := r.PathValue("id")
	if _, err := uuid.Parse(callID); err != nil || len(callID) != uuidLength {
		w.WriteHeader(http.StatusNoContent) // same answer as any other unknown call
		return
	}
	if h.ipLimiter != nil && !h.ipLimiter.Allow(ratelimit.ExtractIP(r)) {
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many requests")
		return
	}
	if h.callLimiter != nil && !h.callLimiter.Allow("call:"+callID) {
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many requests")
		return
	}
	key, ok := decodeCallKey(w, r)
	if !ok {
		return
	}
	// As for the hang-up: the same answer whether the key matched or not.
	_ = h.calls.KeepCallAlive(callID, key) // outcome deliberately not revealed
	w.WriteHeader(http.StatusNoContent)
}
