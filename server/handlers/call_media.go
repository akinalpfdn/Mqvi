package handlers

import (
	"net/http"
	"strconv"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
	"github.com/google/uuid"
)

type CallMediaHandler struct {
	calls   services.CallMediaService
	limiter *ratelimit.MessageRateLimiter
}

func NewCallMediaHandler(calls services.CallMediaService, limiter *ratelimit.MessageRateLimiter) *CallMediaHandler {
	return &CallMediaHandler{calls: calls, limiter: limiter}
}

func (h *CallMediaHandler) Token(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	user, _ := r.Context().Value(ctxkeys.User).(*models.User)
	sid, _ := r.Context().Value(ctxkeys.AuthSessionID).(string)
	if user == nil || sid == "" {
		pkg.Error(w, pkg.ErrUnauthorized)
		return
	}
	id := r.PathValue("id")
	app := r.URL.Query().Get("instance_id")
	parsed, err := uuid.Parse(id)
	if err != nil || parsed.String() != id || app == "" || len(app) > models.MaxInstanceIDLength {
		pkg.Error(w, pkg.ErrBadRequest)
		return
	}
	if !h.limiter.Allow(user.ID) {
		w.Header().Set("Retry-After", strconv.Itoa(h.limiter.CooldownSeconds(user.ID)))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many call token requests")
		return
	}
	resp, err := h.calls.TokenForCall(r.Context(), user.ID, id, app, sid)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, resp)
}
