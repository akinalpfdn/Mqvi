package handlers

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/pkg/geoip"
	"github.com/akinalp/mqvi/pkg/password"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

func TestResetReturnsOnlyVerifiedUsernameOnce(t *testing.T) {
	fx := dbtest.New(t)
	if _, err := fx.DB.Exec("INSERT INTO users (id, username, password_hash) VALUES ('u1','alice','old')"); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.DB.Exec("INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ('u1',?,datetime('now','+1 hour'))", fmt.Sprintf("%x", sha256.Sum256([]byte("fixture")))); err != nil {
		t.Fatal(err)
	}
	svc := services.NewAuthService(repository.NewSQLiteUserRepo(fx.DB), repository.NewSQLiteSessionRepo(fx.DB), repository.NewSQLiteResetTokenRepo(fx.DB), &testutil.MockEventPublisher{}, &testutil.MockEmailSender{}, password.NoopChecker{}, geoip.Noop{}, "test-secret", []byte("0123456789abcdef0123456789abcdef"), 15, 90, 24)
	limit := ratelimit.NewLoginRateLimiter(4, time.Minute)
	defer limit.Stop()
	h := NewAuthHandler(svc, nil, nil, nil, limit, nil, 0, nil)
	for _, want := range []int{http.StatusOK, http.StatusBadRequest} {
		req := httptest.NewRequest(http.MethodPost, "/api/auth/reset-password", strings.NewReader(`{"token":"fixture","new_password":"another horse battery staple","username":"bob"}`))
		rr := httptest.NewRecorder()
		h.ResetPassword(rr, req)
		if rr.Code != want {
			t.Fatalf("status %d, want %d", rr.Code, want)
		}
		var reply struct {
			Data struct {
				Username string `json:"username"`
			} `json:"data"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &reply); err != nil {
			t.Fatal(err)
		}
		if want == http.StatusOK && reply.Data.Username != "alice" {
			t.Fatal("missing verified account")
		}
		if want != http.StatusOK && strings.Contains(rr.Body.String(), "alice") {
			t.Fatal("disclosed account on token replay")
		}
	}
}
