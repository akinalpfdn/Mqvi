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

type testCallMover struct{ id string }

func (m testCallMover) MoveCall(_ context.Context, user, sid, socket, id string) (*models.P2PCallBroadcast, error) {
	if user != "user" || sid != "signed" || socket != "socket" || id != m.id {
		return nil, pkg.ErrForbidden
	}
	return &models.P2PCallBroadcast{ID: id, EndKey: "secret", MoveSeq: 2}, nil
}

func (m testCallMover) CurrentCall(_ context.Context, user string) (*models.P2PCallBroadcast, error) {
	if user != "user" {
		return nil, nil
	}
	return &models.P2PCallBroadcast{ID: m.id}, nil
}

func (m testCallMover) RejoinCall(_ context.Context, id, key string) (*models.CallMediaToken, error) {
	if id != m.id || key != "rejoin" {
		return nil, pkg.ErrForbidden
	}
	return &models.CallMediaToken{URL: "wss://room", Token: "fresh"}, nil
}

func TestCallMoveHandler(t *testing.T) {
	id := uuid.NewString()
	limit := func(n int) *ratelimit.MessageRateLimiter {
		l := ratelimit.NewMessageRateLimiter(n, time.Minute, time.Minute)
		t.Cleanup(l.Stop)
		return l
	}
	serve := func(h *CallMoveHandler, user, sid, path, body string) *httptest.ResponseRecorder {
		mux := http.NewServeMux()
		mux.HandleFunc("GET /api/calls/current", h.Current)
		mux.HandleFunc("POST /api/calls/{id}/move", h.Move)
		mux.HandleFunc("POST /api/calls/{id}/rejoin", h.Rejoin)
		method := http.MethodPost
		if body == "" {
			method = http.MethodGet
		}
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		ctx := context.WithValue(r.Context(), ctxkeys.AuthSessionID, sid)
		if user != "" {
			ctx = context.WithValue(ctx, ctxkeys.User, &models.User{ID: user})
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r.WithContext(ctx))
		return w
	}
	move, socket := "/api/calls/"+id+"/move", `{"socket_id":"socket"}`
	rejoin := "/api/calls/" + id + "/rejoin"
	for _, tc := range []struct {
		name, user, sid, path, body string
		status                      int
		has                         string
	}{
		{"moves", "user", "signed", move, socket, 200, `"end_key":"secret"`},
		{"move number", "user", "signed", move, socket, 200, `"move_seq":2`},
		{"no user", "", "signed", move, socket, 401, ""},
		{"no session", "user", "", move, socket, 401, ""},
		{"no socket", "user", "signed", move, `{}`, 400, ""},
		{"broken body", "user", "signed", move, `{`, 400, ""},
		{"bad id", "user", "signed", "/api/calls/x/move", socket, 400, ""},
		{"refused", "other", "signed", move, socket, 403, ""},
		{"current", "user", "signed", "/api/calls/current", "", 200, `"id":"` + id + `"`},
		{"no current call", "other", "signed", "/api/calls/current", "", 200, `"call":null`},
		{"current without a user", "", "", "/api/calls/current", "", 401, ""},
		{"rejoins with the key alone", "", "", rejoin, `{"key":"rejoin"}`, 200, `"token":"fresh"`},
		{"rejoin with another key", "user", "signed", rejoin, `{"key":"secret"}`, 403, ""},
		{"rejoin without a key", "", "", rejoin, `{}`, 400, ""},
		{"rejoin with a bad id", "", "", "/api/calls/x/rejoin", `{"key":"rejoin"}`, 400, ""},
	} {
		w := serve(NewCallMoveHandler(testCallMover{id}, limit(5), limit(5), limit(5)), tc.user, tc.sid, tc.path, tc.body)
		if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.has) || w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: %d %s", tc.name, w.Code, w.Body.String())
		}
	}

	h := NewCallMoveHandler(testCallMover{id}, limit(1), limit(1), limit(1))
	for range 2 {
		serve(h, "user", "signed", "/api/calls/current", "")
	}
	if w := serve(h, "user", "signed", move, socket); w.Code != 200 {
		t.Fatalf("reads used up the moves: %d", w.Code)
	}
	if w := serve(h, "user", "signed", move, socket); w.Code != 429 {
		t.Fatalf("moves are not limited: %d", w.Code)
	}
	if w := serve(h, "", "", rejoin, `{"key":"rejoin"}`); w.Code != 200 {
		t.Fatalf("rejoin: %d", w.Code)
	}
	if w := serve(h, "", "", rejoin, `{"key":"rejoin"}`); w.Code != 429 {
		t.Fatalf("rejoins are not limited: %d", w.Code)
	}
}
