package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/google/uuid"
)

type testMediaIssuer struct{ id string }

func (i testMediaIssuer) ScreenShareTokenForCall(ctx context.Context, userID, id, app, sid string) (*models.CallMediaToken, error) {
	return i.TokenForCall(ctx, userID, id, app, sid)
}

func (i testMediaIssuer) TokenForCall(ctx context.Context, userID, id, app, sid string) (*models.CallMediaToken, error) {
	if userID != "user" || id != i.id || app != "app" || sid != "signed" {
		return nil, pkg.ErrForbidden
	}
	return &models.CallMediaToken{Token: "test-grant", URL: "wss://example.test"}, nil
}

func TestCallMediaHandler(t *testing.T) {
	for _, share := range []bool{false, true} {
		t.Run(map[bool]string{false: "call", true: "screen share"}[share], func(t *testing.T) { testCallGrant(t, share) })
	}
}

func testCallGrant(t *testing.T, share bool) {
	id := uuid.NewString()
	limiter := ratelimit.NewMessageRateLimiter(2, time.Minute, time.Minute)
	t.Cleanup(limiter.Stop)
	// The other route's budget is already spent: neither may use up the other's.
	spent := ratelimit.NewMessageRateLimiter(1, time.Minute, time.Minute)
	t.Cleanup(spent.Stop)
	spent.Allow("user")
	spent.Allow("user")
	h := NewCallMediaHandler(testMediaIssuer{id}, limiter, spent)
	serve := h.Token
	if share {
		h = NewCallMediaHandler(testMediaIssuer{id}, spent, limiter)
		serve = h.ScreenShareToken
	}
	for _, tc := range []struct {
		id, app, sid string
		status       int
	}{
		{id, "app", "", 401}, {"bad", "app", "signed", 400}, {id, "", "signed", 400},
		{id, strings.Repeat("x", models.MaxInstanceIDLength+1), "signed", 400},
		{id, "other", "signed", 403}, {id, "app", "signed", 200}, {id, "app", "signed", 429},
	} {
		ctx := context.WithValue(t.Context(), ctxkeys.User, &models.User{ID: "user"})
		ctx = context.WithValue(ctx, ctxkeys.AuthSessionID, tc.sid)
		r := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/calls/"+tc.id+"/token?instance_id="+tc.app, nil)
		r.SetPathValue("id", tc.id)
		w := httptest.NewRecorder()
		serve(w, r)
		if w.Code != tc.status || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("status %d, want %d with no-store", w.Code, tc.status)
		}
		if strings.Contains(w.Body.String(), "test-grant") != (w.Code == 200) {
			t.Fatal("incorrect grant disclosure")
		}
		if w.Code == 429 && w.Header().Get("Retry-After") == "" {
			t.Fatal("missing retry header")
		}
	}
}
