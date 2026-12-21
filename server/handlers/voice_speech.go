package handlers

import (
	"encoding/json"
	"io"
	"net/http"

	"github.com/akinalp/mqvi/pkg/clientip"
	"github.com/akinalp/mqvi/pkg/ratelimit"
)

type speechReporter interface {
	NativeSpeech(userID, key string, micActive bool)
}

type NativeSpeechHandler struct {
	service speechReporter
	limit   *ratelimit.MessageRateLimiter
}

func NewNativeSpeechHandler(service speechReporter, limit *ratelimit.MessageRateLimiter) *NativeSpeechHandler {
	return &NativeSpeechHandler{service: service, limit: limit}
}

// Only the random key registered by the current channel owner can refresh AFK.
// Never disclose whether a user, call or key exists.
func (h *NativeSpeechHandler) Report(w http.ResponseWriter, r *http.Request) {
	if h.limit != nil && !h.limit.Allow(clientip.LimitKey(r)) {
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	var body struct {
		User      string `json:"user_id"`
		Key       string `json:"key"`
		MicActive bool   `json:"mic_active"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 512)
	data, err := io.ReadAll(r.Body)
	if err == nil && json.Unmarshal(data, &body) == nil && len(body.User) > 0 && len(body.User) <= 128 && len(body.Key) == 64 {
		h.service.NativeSpeech(body.User, body.Key, body.MicActive)
	}
	w.WriteHeader(http.StatusNoContent)
}
