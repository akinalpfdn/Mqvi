package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
	"github.com/google/uuid"
)

type callSoundRecorder struct {
	services.SoundboardService
	requests []services.CallSoundRequest
}

func (r *callSoundRecorder) PlayInCall(_ context.Context, req services.CallSoundRequest) error {
	r.requests = append(r.requests, req)
	return nil
}

func TestCallSoundHandler(t *testing.T) {
	rec := &callSoundRecorder{}
	limiter := ratelimit.NewMessageRateLimiter(1, time.Minute, time.Minute)
	t.Cleanup(limiter.Stop)
	h := &SoundboardHandler{service: rec, callLimiter: limiter}
	id := uuid.NewString()
	ctx := context.WithValue(t.Context(), ctxkeys.User, &models.User{ID: "me"})
	ctx = context.WithValue(ctx, ctxkeys.ServerID, "source")
	ctx = context.WithValue(ctx, ctxkeys.Permissions, models.PermUseSoundboard)
	for _, tc := range []struct {
		call, app, sid string
		status         int
	}{
		{id, "app", "", 401}, {"bad", "app", "login", 400}, {id, "", "login", 400}, {id, "app", "login", 204}, {id, "app", "login", 429},
	} {
		r := httptest.NewRequestWithContext(context.WithValue(ctx, ctxkeys.AuthSessionID, tc.sid), http.MethodPost, "/?instance_id="+tc.app, nil)
		r.SetPathValue("callId", tc.call)
		r.SetPathValue("soundId", "snd")
		w := httptest.NewRecorder()
		h.PlayInCall(w, r)
		if w.Code != tc.status {
			t.Fatalf("got %d, want %d", w.Code, tc.status)
		}
	}
	want := services.CallSoundRequest{ServerID: "source", SoundID: "snd", Permissions: models.PermUseSoundboard, UserID: "me", CallID: id, InstanceID: "app", AuthSessionID: "login"}
	if len(rec.requests) != 1 || rec.requests[0] != want {
		t.Fatalf("wrong requests: %+v", rec.requests)
	}
}
