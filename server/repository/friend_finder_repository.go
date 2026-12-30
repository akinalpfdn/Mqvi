package repository

import (
	"context"

	"github.com/akinalp/mqvi/models"
)

// FriendFinderRepository looks for people to befriend.
type FriendFinderRepository interface {
	// Search lists whom the typed text may mean, by username or display name.
	Search(ctx context.Context, userID, typed string, limit int) ([]models.FoundPerson, error)
	// Suggest lists people the user may know, the likeliest first.
	Suggest(ctx context.Context, userID string, limit int) ([]models.FriendSuggestion, error)
	// Dismiss keeps somebody out of the user's suggestions for good. An unknown id is no error.
	Dismiss(ctx context.Context, userID, dismissedID string) error
}
