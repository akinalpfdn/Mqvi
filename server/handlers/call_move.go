package handlers

import (
	"encoding/json"
	"net/http"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/clientip"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
)

// CallMoveHandler lets a user carry a running 1:1 call to another of their devices.
type CallMoveHandler struct {
	calls services.CallMoveService
	moves *ratelimit.MessageRateLimiter
	reads *ratelimit.MessageRateLimiter
	keyed *ratelimit.MessageRateLimiter
}

// NewCallMoveHandler takes a budget each: reading the current call must not use up the moves. keyed is
// per address, for the request without a session.
func NewCallMoveHandler(calls services.CallMoveService, moves, reads, keyed *ratelimit.MessageRateLimiter) *CallMoveHandler {
	return &CallMoveHandler{calls: calls, moves: moves, reads: reads, keyed: keyed}
}

// Rejoin has no session: a phone's native layer sends it while its page sleeps, and the key from the
// move is the credential. The same refusal whether the key is wrong or the call is over.
func (h *CallMoveHandler) Rejoin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if h.keyed != nil && !h.keyed.Allow(clientip.LimitKey(r)) {
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many requests")
		return
	}
	id, ok := callIDFromPath(w, r)
	if !ok {
		return
	}
	key, ok := decodeCallKey(w, r)
	if !ok {
		return
	}
	grant, err := h.calls.RejoinCall(r.Context(), id, key)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, grant)
}

// Move answers the asking app only, with the key to its side of the call.
func (h *CallMoveHandler) Move(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	user, _ := r.Context().Value(ctxkeys.User).(*models.User)
	sid, _ := r.Context().Value(ctxkeys.AuthSessionID).(string)
	if user == nil || sid == "" {
		pkg.Error(w, pkg.ErrUnauthorized)
		return
	}
	id, ok := callIDFromPath(w, r)
	if !ok || rateLimited(w, h.moves, user.ID) {
		return
	}
	var body struct {
		SocketID string `json:"socket_id"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body) != nil || body.SocketID == "" {
		pkg.Error(w, pkg.ErrBadRequest)
		return
	}
	call, err := h.calls.MoveCall(r.Context(), user.ID, sid, body.SocketID, id)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, call)
}

// Current tells any of the user's devices about their running 1:1 call, without a key.
func (h *CallMoveHandler) Current(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	user, _ := r.Context().Value(ctxkeys.User).(*models.User)
	if user == nil {
		pkg.Error(w, pkg.ErrUnauthorized)
		return
	}
	if rateLimited(w, h.reads, user.ID) {
		return
	}
	call, err := h.calls.CurrentCall(r.Context(), user.ID)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, models.OwnCall{Call: call})
}
