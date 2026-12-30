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

	// GetByPair finds the record between two users (direction-independent). With mutual
	// blocks two rows exist; callers that only ask "is anything between them" are fine,
	// callers acting on ONE side's row must use GetDirected.
	GetByPair(ctx context.Context, userID, friendID string) (*models.Friendship, error)
	// GetDirected finds the record where userID is the row owner (blocker / requester).
	GetDirected(ctx context.Context, userID, friendID string) (*models.Friendship, error)

	// ListFriends returns accepted friends. Bidirectional: user_id = me OR friend_id = me.
	ListFriends(ctx context.Context, userID string) ([]models.FriendshipWithUser, error)
	// ListPresencePeerIDs returns the deduped user IDs this user has an accepted friendship or a
	// DM channel with — the people entitled to their presence who may share no server with them.
	// One query, loaded once per WS connection; see PHASE-56.
	ListPresencePeerIDs(ctx context.Context, userID string) ([]string, error)

	// ListIncoming returns pending requests where friend_id = me.
	ListIncoming(ctx context.Context, userID string) ([]models.FriendshipWithUser, error)

	// ListOutgoing returns pending requests where user_id = me.
	ListOutgoing(ctx context.Context, userID string) ([]models.FriendshipWithUser, error)

	UpdateStatus(ctx context.Context, id string, status models.FriendshipStatus) error
	// Delete removes the record if it still has the status it was read with, else ErrNotFound: a request accepted
	// meanwhile must not go as a request.
	Delete(ctx context.Context, friendship *models.Friendship) error
	// DeleteAndDismiss is Delete, and neither of the two is suggested to the other again.
	DeleteAndDismiss(ctx context.Context, friendship *models.Friendship) error
	// EndFriendship removes an accepted friendship, whichever side asked for it, and neither is suggested to the other
	// again. ErrNotFound when they are not friends (any more).
	EndFriendship(ctx context.Context, userID, friendID string) error

	// ListBlocked returns users blocked by this user (user_id = me, status = blocked).
	ListBlocked(ctx context.Context, userID string) ([]models.FriendshipWithUser, error)

	// IsBlocked checks if a block exists in either direction between two users.
	IsBlocked(ctx context.Context, userA, userB string) (bool, error)
}
