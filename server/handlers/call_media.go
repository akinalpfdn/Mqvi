package handlers

import (
	"context"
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
	calls        services.CallMediaService
	limiter      *ratelimit.MessageRateLimiter
	shareLimiter *ratelimit.MessageRateLimiter
	stopLimiter  *ratelimit.MessageRateLimiter
}

func NewCallMediaHandler(calls services.CallMediaService, limiter, shareLimiter, stopLimiter *ratelimit.MessageRateLimiter) *CallMediaHandler {
	return &CallMediaHandler{calls: calls, limiter: limiter, shareLimiter: shareLimiter, stopLimiter: stopLimiter}
}

func (h *CallMediaHandler) Token(w http.ResponseWriter, r *http.Request) {
	h.grant(w, r, h.limiter, h.calls.TokenForCall)
}

// ScreenShareToken has its own budget: repeated share attempts must not use up the tokens the call
// itself needs to reconnect.
func (h *CallMediaHandler) ScreenShareToken(w http.ResponseWriter, r *http.Request) {
	h.grant(w, r, h.shareLimiter, h.calls.ScreenShareTokenForCall)
}

// ScreenShareStop is VoiceHandler.ScreenShareStop for a share in a call.
func (h *CallMediaHandler) ScreenShareStop(w http.ResponseWriter, r *http.Request) {
	userID, req, ok := readShareStop(w, r, h.stopLimiter)
	if !ok {
		return
	}
	id, ok := callIDFromPath(w, r)
	if !ok {
		return
	}
	h.calls.RecordCallShareStop(userID, id, req.Engine, req.Reason, req.Detail, req.AliveMs)
	w.WriteHeader(http.StatusNoContent)
}

// ScreenShareFallback is VoiceHandler.ScreenShareFallback for a share in a call.
func (h *CallMediaHandler) ScreenShareFallback(w http.ResponseWriter, r *http.Request) {
	userID, req, ok := readShareFallback(w, r, h.shareLimiter)
	if !ok {
		return
	}
	id, ok := callIDFromPath(w, r)
	if !ok {
		return
	}
	h.calls.RecordCallShareFallback(userID, id, req.Engine, req.Reason, req.Detail)
	w.WriteHeader(http.StatusNoContent)
}

func callIDFromPath(w http.ResponseWriter, r *http.Request) (string, bool) {
	id := r.PathValue("id")
	if parsed, err := uuid.Parse(id); err != nil || parsed.String() != id {
		pkg.Error(w, pkg.ErrBadRequest)
		return "", false
	}
	return id, true
}

type callGrant func(ctx context.Context, userID, callID, instanceID, authSessionID string) (*models.CallMediaToken, error)

func (h *CallMediaHandler) grant(w http.ResponseWriter, r *http.Request, limiter *ratelimit.MessageRateLimiter, issue callGrant) {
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
	if !limiter.Allow(user.ID) {
		w.Header().Set("Retry-After", strconv.Itoa(limiter.CooldownSeconds(user.ID)))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many call token requests")
		return
	}
	resp, err := issue(r.Context(), user.ID, id, app, sid)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, resp)
}
