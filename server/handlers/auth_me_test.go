package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/testutil"
)

// The settings screen starts from this answer.
func TestMe_ShouldTellTheOwnerTheirPrivacySettings(t *testing.T) {
	h := &AuthHandler{urlSigner: &testutil.MockFileURLSigner{}}
	for on, want := range map[bool]string{false: `"read_receipts":false,"can_be_suggested":false`, true: `"read_receipts":true,"can_be_suggested":true`} {
		req := httptest.NewRequest(http.MethodGet, "/api/users/me", nil)
		req = req.WithContext(context.WithValue(req.Context(), ctxkeys.User, &models.User{ID: "u1", ReadReceipts: on, CanBeSuggested: on}))
		rec := httptest.NewRecorder()
		h.Me(rec, req)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), want) || !strings.Contains(rec.Body.String(), `"id":"u1"`) {
			t.Errorf("got %d %s, want %s", rec.Code, rec.Body, want)
		}
	}
}
