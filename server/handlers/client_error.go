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

// maxClientErrorBody fits a full batch of truncated reports with room for JSON overhead.
const maxClientErrorBody = 32 << 10

// ClientErrorRecorder stores scrubbed client error reports against a user (nil when signed out).
type ClientErrorRecorder interface {
	Record(reports []services.ClientErrorReport, userID *string)
}

// ClientErrorHandler serves POST /api/client-errors behind the optional auth middleware: a signed-in
// client's reports carry its user, and errors on the sign-in screen still get in without one. Being
// public, it is bounded per IP (per minute and per day) and by body size; no IP is stored.
type ClientErrorHandler struct {
	recorder ClientErrorRecorder
	limiter  *ratelimit.MessageRateLimiter
	// A render crash comes alone (the client sends it at once, as the app reloads over it) and has
	// its own per-IP budget, so earlier ordinary reports cannot use up the slot it needs.
	renderLimiter *ratelimit.MessageRateLimiter
	// Every class, per IP per day: without it one address could fill the service's daily cap
	// in about an hour and silence reporting for everyone until it resets.
	dailyLimiter *ratelimit.MessageRateLimiter
}

func NewClientErrorHandler(recorder ClientErrorRecorder, limiter, renderLimiter, dailyLimiter *ratelimit.MessageRateLimiter) *ClientErrorHandler {
	return &ClientErrorHandler{recorder: recorder, limiter: limiter, renderLimiter: renderLimiter, dailyLimiter: dailyLimiter}
}

func (h *ClientErrorHandler) Report(w http.ResponseWriter, r *http.Request) {
	// Decoded before the limit check: which budget applies depends on what the batch holds.
	r.Body = http.MaxBytesReader(w, r.Body, maxClientErrorBody)
	var body struct {
		Errors []services.ClientErrorReport `json:"errors"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Errors) == 0 {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "errors are required")
		return
	}

	var userID *string
	if user, ok := r.Context().Value(ctxkeys.User).(*models.User); ok && user != nil {
		userID = &user.ID
	}
	if len(body.Errors) > services.MaxClientErrorsPerBatch {
		body.Errors = body.Errors[:services.MaxClientErrorsPerBatch]
	}

	// Older clients can mix diagnostics and errors. Charge only the corresponding
	// class for each part, and keep ordinary reports even when media is throttled.
	var ordinary, media []services.ClientErrorReport
	for _, report := range body.Errors {
		if report.Event != "" {
			media = append(media, report)
			continue
		}
		if len(body.Errors) > 1 && report.Kind == "render" {
			report.Kind = "error"
		}
		ordinary = append(ordinary, report)
	}
	ip := clientip.LimitKey(r)
	class, limiter := "error", h.limiter
	if len(ordinary) == 1 && ordinary[0].Kind == "render" {
		class, limiter = "render", h.renderLimiter
	}
	var admitted []services.ClientErrorReport
	var retry string
	if len(ordinary) != 0 {
		retry = h.retryAfter(class+":"+ip, limiter)
		if retry == "" {
			admitted = ordinary
		}
	}
	if len(media) != 0 {
		wait := h.retryAfter("media:"+ip, h.limiter)
		if wait == "" {
			admitted = append(admitted, media...)
		} else if retry == "" {
			retry = wait
		}
	}
	if len(admitted) == 0 {
		// Native WebViews call this endpoint across origins.
		w.Header().Add("Access-Control-Expose-Headers", "Retry-After")
		w.Header().Set("Retry-After", retry)
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many requests")
		return
	}
	h.recorder.Record(admitted, userID)
	w.WriteHeader(http.StatusNoContent)
}

func (h *ClientErrorHandler) retryAfter(key string, limiter *ratelimit.MessageRateLimiter) string {
	if limiter != nil && !limiter.Allow(key) {
		return "60"
	}
	if h.dailyLimiter != nil && !h.dailyLimiter.Allow(key) {
		return "86400"
	}
	return ""
}
