package handlers

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type recordingKeeper struct{ callID, key string }

func (r *recordingKeeper) KeepCallAlive(callID, key string) error {
	r.callID, r.key = callID, key
	return nil
}

func alive(h *P2PAliveHandler, body string) *httptest.ResponseRecorder {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/calls/{id}/alive", h.Alive)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/calls/c1/alive", strings.NewReader(body)))
	return rec
}

func TestP2PAlive(t *testing.T) {
	keeper := &recordingKeeper{}
	h := NewP2PAliveHandler(keeper, nil)

	if rec := alive(h, `{"key":"k"}`); rec.Code != http.StatusNoContent {
		t.Fatalf("status %d, want 204", rec.Code)
	}
	if keeper.callID != "c1" || keeper.key != "k" {
		t.Errorf("kept %q alive with %q", keeper.callID, keeper.key)
	}
	for _, bad := range []string{``, `{}`, `{"key":""}`, `not json`} {
		if rec := alive(h, bad); rec.Code != http.StatusBadRequest {
			t.Errorf("body %q: status %d, want 400", bad, rec.Code)
		}
	}
}
