package handlers

import (
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/ws"
)

// voiceSessionService is what VoiceSessionHandler needs of the voice service.
type voiceSessionService interface {
	LeaveVoice(leave ws.VoiceLeave) bool
	VoiceSelf(userID, app, joinID string) models.VoiceSelf
}

// voiceLeaveBodyMax bounds a leave request: a few short ids and a reason code.
const voiceLeaveBodyMax = 1 << 10

// VoiceSessionHandler answers an app about its own call over HTTP: leaving it when the websocket may
// be half-open, and asking whose it is after a drop. Only the caller's own call, scoped to the app.
type VoiceSessionHandler struct {
	voiceService voiceSessionService
	limiter      *ratelimit.MessageRateLimiter
}

func NewVoiceSessionHandler(voiceService voiceSessionService, limiter *ratelimit.MessageRateLimiter) *VoiceSessionHandler {
	return &VoiceSessionHandler{voiceService: voiceService, limiter: limiter}
}

// Leave handles POST /api/voice/leave. Ends the caller's call only when it is this app's and in the
// named channel, so a leave replayed late never ends a call made since.
func (h *VoiceSessionHandler) Leave(w http.ResponseWriter, r *http.Request) {
	user, ok := h.allowed(w, r)
	if !ok {
		return
	}
	var req models.VoiceLeaveRequest
	r.Body = http.MaxBytesReader(w, r.Body, voiceLeaveBodyMax)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}
	// Both required: an unscoped leave would end whatever call the user is in, on any device.
	if req.ChannelID == "" || req.InstanceID == "" || len(req.InstanceID) > models.MaxInstanceIDLength ||
		len(req.LeaveID) > models.MaxInstanceIDLength || len(req.JoinID) > models.MaxInstanceIDLength {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "channel_id and instance_id are required")
		return
	}
	left := h.voiceService.LeaveVoice(ws.VoiceLeave{
		UserID:    user.ID,
		App:       req.InstanceID,
		ChannelID: req.ChannelID,
		LeaveID:   req.LeaveID,
		JoinID:    req.JoinID,
		Reason:    req.Reason,
	})
	pkg.JSON(w, http.StatusOK, map[string]bool{"left": left})
}

// Self handles GET /api/voice/self?instance_id=&join_id=. The caller's call, and whether it is this
// app's; join_id names the call the app holds, so a call another app took over is answered as such.
func (h *VoiceSessionHandler) Self(w http.ResponseWriter, r *http.Request) {
	user, ok := h.allowed(w, r)
	if !ok {
		return
	}
	app := r.URL.Query().Get("instance_id")
	if app == "" || len(app) > models.MaxInstanceIDLength {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "instance_id is required")
		return
	}
	joinID := r.URL.Query().Get("join_id")
	if len(joinID) > models.MaxInstanceIDLength {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "join_id is too long")
		return
	}
	pkg.JSON(w, http.StatusOK, h.voiceService.VoiceSelf(user.ID, app, joinID))
}

func (h *VoiceSessionHandler) allowed(w http.ResponseWriter, r *http.Request) (*models.User, bool) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return nil, false
	}
	if h.limiter != nil && !h.limiter.Allow(user.ID) {
		w.Header().Set("Retry-After", strconv.Itoa(h.limiter.CooldownSeconds(user.ID)))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many voice session requests")
		return nil, false
	}
	return user, true
}
