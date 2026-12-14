package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil"
)

func TestSessionProofEndpoint(t *testing.T) {
	limiter := ratelimit.NewLoginRateLimiter(2, time.Minute)
	defer limiter.Stop()
	repo := &testutil.MockSessionRepo{GetByIDFn: func(context.Context, string) (*models.Session, error) { return nil, pkg.ErrNotFound }}
	h := NewSessionProofHandler(services.NewSessionProof(repo, "https://live.example"), limiter)
	send := func(body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/auth/session-proof", strings.NewReader(body)))
		return rec
	}
	if got := send("{"); got.Code != 400 {
		t.Fatal("malformed challenge accepted")
	}
	body := `{"sid":"0123456789abcdef","nonce":"` + strings.Repeat("a", 64) + `","proof":"` + strings.Repeat("b", 64) + `"}`
	rec := send(body)
	if rec.Code != 200 || rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("Set-Cookie") != "" {
		t.Fatal("unexpected response headers")
	}
	var response struct {
		Success bool              `json:"success"`
		Data    map[string]string `json:"data"`
	}
	if json.Unmarshal(rec.Body.Bytes(), &response) != nil || !response.Success || len(response.Data) != 1 || response.Data["proof"] != "" {
		t.Fatal("an unknown session must yield an empty proof")
	}
	if got := send(body); got.Code != 429 {
		t.Fatal("missing rate limit")
	}
}
