package handlers

import (
	"context"
	"net/http"

	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/clientip"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
	"github.com/google/uuid"
)

type RingResponder interface {
	RespondToRing(context.Context, string, string, bool) (*services.NotificationAnswer, error)
}

type CallNotificationHandler struct {
	calls   RingResponder
	limiter *ratelimit.MessageRateLimiter
}

func NewCallNotificationHandler(calls RingResponder, limiter *ratelimit.MessageRateLimiter) *CallNotificationHandler {
	return &CallNotificationHandler{calls, limiter}
}

func (h *CallNotificationHandler) Respond(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if h.limiter != nil && !h.limiter.Allow(clientip.LimitKey(r)) {
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many requests")
		return
	}
	id, action := r.PathValue("id"), r.PathValue("action")
	if parsed, err := uuid.Parse(id); err != nil || parsed.String() != id || (action != "answer" && action != "decline") {
		pkg.Error(w, pkg.ErrBadRequest)
		return
	}
	key, ok := decodeCallKey(w, r)
	if !ok {
		return
	}
	answer, err := h.calls.RespondToRing(r.Context(), id, key, action == "answer")
	if err != nil {
		pkg.Error(w, err)
		return
	}
	if answer == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	pkg.JSON(w, http.StatusOK, answer)
}
