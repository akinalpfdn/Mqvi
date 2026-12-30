package handlers

import (
	"net/http"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
)

// FriendFinderHandler serves the search and the suggestions of the add-friend area.
type FriendFinderHandler struct {
	finder      services.FriendFinderService
	searches    *ratelimit.MessageRateLimiter
	suggestions *ratelimit.MessageRateLimiter
}

func NewFriendFinderHandler(finder services.FriendFinderService, searches, suggestions *ratelimit.MessageRateLimiter) *FriendFinderHandler {
	return &FriendFinderHandler{finder: finder, searches: searches, suggestions: suggestions}
}

// Search handles GET /api/friends/search?q=
func (h *FriendFinderHandler) Search(w http.ResponseWriter, r *http.Request) {
	answerLimited(w, r, h.searches, func(userID string) (any, error) {
		return h.finder.Search(r.Context(), userID, r.URL.Query().Get("q"))
	})
}

// Suggest handles GET /api/friends/suggestions
func (h *FriendFinderHandler) Suggest(w http.ResponseWriter, r *http.Request) {
	answerLimited(w, r, h.suggestions, func(userID string) (any, error) {
		return h.finder.Suggest(r.Context(), userID)
	})
}

// Dismiss handles DELETE /api/friends/suggestions/{userId}. The answer does not say whether the id is anybody's.
func (h *FriendFinderHandler) Dismiss(w http.ResponseWriter, r *http.Request) {
	answerLimited(w, r, h.suggestions, func(userID string) (any, error) {
		return map[string]string{"message": "suggestion dismissed"}, h.finder.Dismiss(r.Context(), userID, r.PathValue("userId"))
	})
}

// answerLimited runs a request of the signed-in user within a limit and answers what it returns.
func answerLimited(w http.ResponseWriter, r *http.Request, limiter *ratelimit.MessageRateLimiter, run func(userID string) (any, error)) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}
	if rateLimited(w, limiter, user.ID) {
		return
	}
	data, err := run(user.ID)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, data)
}
