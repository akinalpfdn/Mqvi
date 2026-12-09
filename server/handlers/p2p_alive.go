package handlers

import (
	"net/http"

	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ratelimit"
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

func NewP2PAliveHandler(calls CallKeyKeeper, callLimiter, ipLimiter *ratelimit.MessageRateLimiter) *P2PAliveHandler {
	return &P2PAliveHandler{calls: calls, callLimiter: callLimiter, ipLimiter: ipLimiter}
}

func (h *P2PAliveHandler) Alive(w http.ResponseWriter, r *http.Request) {
	if h.ipLimiter != nil && !h.ipLimiter.Allow(ratelimit.ExtractIP(r)) {
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many requests")
		return
	}
	if h.callLimiter != nil && !h.callLimiter.Allow("call:"+r.PathValue("id")) {
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many requests")
		return
	}
	key, ok := decodeCallKey(w, r)
	if !ok {
		return
	}
	// As for the hang-up: the same answer whether the key matched or not.
	_ = h.calls.KeepCallAlive(r.PathValue("id"), key) // outcome deliberately not revealed
	w.WriteHeader(http.StatusNoContent)
}
