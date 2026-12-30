package repository

import (
	"context"

	"github.com/akinalp/mqvi/models"
)

// FriendshipRepository defines data access for friendships.
type FriendshipRepository interface {
	// Create creates a new friendship record (status = pending).
	Create(ctx context.Context, friendship *models.Friendship) error

	GetByID(ctx context.Context, id string) (*models.Friendship, error)

	// InTx runs fn with a repository whose reads and writes are one transaction. Whoever changes what is between two
	// people reads it in there: otherwise the other one's request, answer or block can come in between.
	InTx(ctx context.Context, fn func(tx FriendshipRepository) error) error

	// GetByPair finds what is between two users, whoever it came from: a block before a friendship before a request.
	// Callers acting on ONE side's row must use GetDirected.
	GetByPair(ctx context.Context, userID, friendID string) (*models.Friendship, error)
	// GetDirected finds the record where userID is the row owner (blocker / requester).
	GetDirected(ctx context.Context, userID, friendID string) (*models.Friendship, error)

	// ListFriends returns accepted friends. Bidirectional: user_id = me OR friend_id = me.
	ListFriends(ctx context.Context, userID string) ([]models.FriendshipWithUser, error)
	// ListPresencePeerIDs returns the deduped user IDs this user has an accepted friendship or a
	// DM channel with, blocks either way left out — the people entitled to their presence who may share no server with
	// them. One query, loaded once per WS connection; see PHASE-56.
	ListPresencePeerIDs(ctx context.Context, userID string) ([]string, error)
	// SharePresence says whether two users are in each other's ListPresencePeerIDs.
	SharePresence(ctx context.Context, userA, userB string) (bool, error)

	// ListIncoming returns pending requests where friend_id = me.
	ListIncoming(ctx context.Context, userID string) ([]models.FriendshipWithUser, error)

	// ListOutgoing returns pending requests where user_id = me.
	ListOutgoing(ctx context.Context, userID string) ([]models.FriendshipWithUser, error)

	UpdateStatus(ctx context.Context, id string, status models.FriendshipStatus) error
	Delete(ctx context.Context, id string) error
	// DeleteOpen removes the requests and the friendship between two users, in both directions, and says whether there
	// was one. Blocks stay.
	DeleteOpen(ctx context.Context, userA, userB string) (bool, error)
	// Dismiss keeps two users out of each other's suggestions from now on.
	Dismiss(ctx context.Context, userA, userB string) error

	// ListBlocked returns users blocked by this user (user_id = me, status = blocked).
	ListBlocked(ctx context.Context, userID string) ([]models.FriendshipWithUser, error)

	// IsBlocked checks if a block exists in either direction between two users.
	IsBlocked(ctx context.Context, userA, userB string) (bool, error)
}
