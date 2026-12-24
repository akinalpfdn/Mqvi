package repository

import (
	"context"
	"errors"

	"github.com/akinalp/mqvi/models"
)

// ErrDuplicateClientNonce is returned by a create whose (author, client_nonce) is already stored:
// the request is a retry of a send that went through, not a new message.
var ErrDuplicateClientNonce = errors.New("client nonce already used")

// MessageRepository defines data access for messages.
// GetByChannelID uses cursor-based pagination (beforeID + limit).
type MessageRepository interface {
	// Create stores the message with its Attachments, Mentions and RoleMentions and counts it unread, all or nothing;
	// ErrDuplicateClientNonce when its author already used its nonce.
	Create(ctx context.Context, message *models.Message) error
	// GetByAuthorNonce returns the id and channel of the author's message with that nonce, or
	// pkg.ErrNotFound.
	GetByAuthorNonce(ctx context.Context, userID, nonce string) (id, channelID string, err error)
	// CreatePosition is where the channel's log has the message's create; zero when it reaches back less far.
	CreatePosition(ctx context.Context, channelID, messageID string) (models.ChangePosition, error)
	GetByID(ctx context.Context, id string) (*models.Message, error)
	InChannel(ctx context.Context, messageID, channelID string) (bool, error)
	GetByChannelID(ctx context.Context, channelID string, beforeID string, limit int) ([]models.Message, error)
	// Update stores the edit, replaces the message's Mentions and RoleMentions, and fills message with what it then
	// holds: an edit event replaces the whole row on every screen.
	Update(ctx context.Context, message *models.Message) error
	Delete(ctx context.Context, message *models.Message) error
	// ChangeLogHead is a position no channel has changed after; read it before the page it belongs to.
	ChangeLogHead(ctx context.Context) (int64, error)
	Changes(ctx context.Context, channelID string, after int64, limit int, creates bool) (*models.MessageChanges, error)
}
