package handlers

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/clientip"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
)

type SessionProver interface {
	Enabled() bool
	Answer(context.Context, services.SessionChallenge) (string, error)
}

type SessionProofHandler struct {
	proof   SessionProver
	limiter *ratelimit.LoginRateLimiter
}

func NewSessionProofHandler(proof SessionProver, limiter *ratelimit.LoginRateLimiter) *SessionProofHandler {
	return &SessionProofHandler{proof: proof, limiter: limiter}
}

func (h *SessionProofHandler) Enabled() bool { return h.proof.Enabled() }

func (h *SessionProofHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if h.limiter != nil && !h.limiter.Allow(clientip.LimitKey(r)) {
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many session checks")
		return
	}
	var challenge services.SessionChallenge
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&challenge); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid session challenge")
		return
	}
	answer, err := h.proof.Answer(r.Context(), challenge)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, map[string]string{"proof": answer})
}
