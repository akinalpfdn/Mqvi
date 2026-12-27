package handlers

import (
	"context"
	"fmt"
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

type testMediaIssuer struct {
	id    string
	stops *[]string
}

func (i testMediaIssuer) RecordCallShareStop(userID, callID, engine, reason, detail string, aliveMs int64) {
	*i.stops = append(*i.stops, fmt.Sprint(userID, " ", callID, " ", engine, " ", reason, " ", len(detail), " ", aliveMs))
}

func (i testMediaIssuer) RecordCallShareFallback(userID, callID, engine, reason, detail string) {
	*i.stops = append(*i.stops, fmt.Sprint(userID, " ", callID, " ", engine, " ", reason, " ", len(detail)))
}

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
	h := NewCallMediaHandler(testMediaIssuer{id: id}, limiter, spent, spent)
	serve := h.Token
	if share {
		h = NewCallMediaHandler(testMediaIssuer{id: id}, spent, limiter, spent)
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

func TestCallShareStop_ShouldRecordOnlyABoundedReportFromASignedInUser(t *testing.T) {
	id := uuid.NewString()
	long := strings.Repeat("d", models.ScreenShareFallbackDetailMax+50)
	for _, tc := range []struct {
		name, id, body string
		anonymous      bool
		status         int
		want           string
	}{
		{name: "failed start", id: id, body: `{"engine":"mobile","reason":"start_failed","alive_ms":-4,"detail":"` + long + `"}`,
			status: 204, want: fmt.Sprintf("user %s mobile start_failed %d 0", id, models.ScreenShareFallbackDetailMax)},
		{name: "no engine means browser", id: id, body: `{"reason":"unpublished","alive_ms":900}`,
			status: 204, want: "user " + id + " browser unpublished 0 900"},
		{name: "anonymous", id: id, body: `{"reason":"unpublished"}`, anonymous: true, status: 401},
		{name: "not a call id", id: "x", body: `{"reason":"unpublished"}`, status: 400},
		{name: "unknown reason", id: id, body: `{"reason":"<b>"}`, status: 400},
		{name: "unknown engine", id: id, body: `{"reason":"unpublished","engine":"<b>"}`, status: 400},
		{name: "oversized", id: id, body: `{"reason":"unpublished","detail":"` + strings.Repeat("d", models.VoiceReportBodyMax) + `"}`, status: 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			limiter := ratelimit.NewMessageRateLimiter(1, time.Minute, time.Minute)
			t.Cleanup(limiter.Stop)
			var stops []string
			h := NewCallMediaHandler(testMediaIssuer{id: id, stops: &stops}, nil, nil, limiter)
			send := func() int {
				ctx := t.Context()
				if !tc.anonymous {
					ctx = context.WithValue(ctx, ctxkeys.User, &models.User{ID: "user"})
				}
				r := httptest.NewRequestWithContext(ctx, http.MethodPost, "/", strings.NewReader(tc.body))
				r.SetPathValue("id", tc.id)
				w := httptest.NewRecorder()
				h.ScreenShareStop(w, r)
				return w.Code
			}
			if got := send(); got != tc.status {
				t.Fatalf("status %d, want %d", got, tc.status)
			}
			if got := strings.Join(stops, "|"); got != tc.want {
				t.Fatalf("recorded %q, want %q", got, tc.want)
			}
			if !tc.anonymous && (send() != http.StatusTooManyRequests || strings.Join(stops, "|") != tc.want) {
				t.Fatal("reports are not rate limited")
			}
		})
	}
}

func TestCallShareFallback_ShouldRecordOnlyABoundedReportFromASignedInUser(t *testing.T) {
	id := uuid.NewString()
	long := strings.Repeat("d", models.ScreenShareFallbackDetailMax+50)
	for _, tc := range []struct {
		name, id, body string
		anonymous      bool
		status         int
		want           string
	}{
		{name: "helper failed", id: id, body: `{"engine":"sharp_hdr","reason":"helper_failed","detail":"` + long + `"}`,
			status: 204, want: fmt.Sprintf("user %s sharp_hdr helper_failed %d", id, models.ScreenShareFallbackDetailMax)},
		{name: "no engine means smooth", id: id, body: `{"reason":"no_token"}`, status: 204, want: "user " + id + " smooth no_token 0"},
		{name: "anonymous", id: id, body: `{"reason":"no_token"}`, anonymous: true, status: 401},
		{name: "not a call id", id: "x", body: `{"reason":"no_token"}`, status: 400},
		{name: "unknown reason", id: id, body: `{"reason":"<b>"}`, status: 400},
		{name: "unknown engine", id: id, body: `{"reason":"no_token","engine":"browser"}`, status: 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			limiter := ratelimit.NewMessageRateLimiter(1, time.Minute, time.Minute)
			t.Cleanup(limiter.Stop)
			var rows []string
			h := NewCallMediaHandler(testMediaIssuer{id: id, stops: &rows}, nil, limiter, nil)
			send := func() int {
				ctx := t.Context()
				if !tc.anonymous {
					ctx = context.WithValue(ctx, ctxkeys.User, &models.User{ID: "user"})
				}
				r := httptest.NewRequestWithContext(ctx, http.MethodPost, "/", strings.NewReader(tc.body))
				r.SetPathValue("id", tc.id)
				w := httptest.NewRecorder()
				h.ScreenShareFallback(w, r)
				return w.Code
			}
			if got := send(); got != tc.status {
				t.Fatalf("status %d, want %d", got, tc.status)
			}
			if got := strings.Join(rows, "|"); got != tc.want {
				t.Fatalf("recorded %q, want %q", got, tc.want)
			}
			if !tc.anonymous && send() != http.StatusTooManyRequests {
				t.Fatal("reports are not rate limited")
			}
		})
	}
}
