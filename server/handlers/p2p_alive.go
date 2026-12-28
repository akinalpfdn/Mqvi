package handlers

import (
	"errors"
	"net/http"

	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/clientip"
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
// No per-call limit: both sides of a call share its id, and anyone who learned the id could use
// up such a limit with wrong keys and hang the call up. A wrong key costs a map lookup; the UUID
// check and a broad per-IP ceiling bound floods (many callers share one CGNAT or office address).
type P2PAliveHandler struct {
	calls     CallKeyKeeper
	ipLimiter *ratelimit.MessageRateLimiter
}

// uuidLength is the canonical form uuid.New().String() produces; uuid.Parse also accepts others.
const uuidLength = 36

func NewP2PAliveHandler(calls CallKeyKeeper, ipLimiter *ratelimit.MessageRateLimiter) *P2PAliveHandler {
	return &P2PAliveHandler{calls: calls, ipLimiter: ipLimiter}
}

func (h *P2PAliveHandler) Alive(w http.ResponseWriter, r *http.Request) {
	// Call ids are UUIDs. Anything else is no call, answered before any limiter keeps it as a key
	// (up to the request line's size, for a minute) or the service looks it up.
	callID := r.PathValue("id")
	if _, err := uuid.Parse(callID); err != nil || len(callID) != uuidLength {
		w.WriteHeader(http.StatusNoContent) // same answer as any other unknown call
		return
	}
	if h.ipLimiter != nil && !h.ipLimiter.Allow(clientip.LimitKey(r)) {
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many requests")
		return
	}
	key, ok := decodeCallKey(w, r)
	if !ok {
		return
	}
	// A phone with a sleeping page has no other way to learn that its call moved to another device.
	// Any other outcome is not revealed, as for the hang-up.
	if err := h.calls.KeepCallAlive(callID, key); errors.Is(err, pkg.ErrForbidden) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
