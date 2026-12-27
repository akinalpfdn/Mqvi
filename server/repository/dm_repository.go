package repository

import (
	"context"
	"errors"

	"github.com/akinalp/mqvi/models"
)

// ErrRequestStarted is returned by CreateRequestMessage when the conversation is no longer never-requested.
var ErrRequestStarted = errors.New("dm request already started")

// DMRepository defines data access for direct messages.
type DMRepository interface {
	// Channel operations
	GetChannelByUsers(ctx context.Context, user1ID, user2ID string) (*models.DMChannel, error)
	GetChannelByID(ctx context.Context, id string) (*models.DMChannel, error)
	ListChannels(ctx context.Context, userID string) ([]models.DMChannelWithUser, error)
	CreateChannel(ctx context.Context, channel *models.DMChannel) error
	UpdateChannelStatus(ctx context.Context, channelID, status string) error
	CountMessagesBySender(ctx context.Context, channelID, userID string) (int, error)
	DeleteChannel(ctx context.Context, channelID string) error
	SetE2EEEnabled(ctx context.Context, channelID string, enabled bool) error
	// IsChannelMuted reports whether the user has an active mute (muted_until in the
	// future) on the DM channel — used to suppress push notifications.
	IsChannelMuted(ctx context.Context, userID, channelID string) (bool, error)

	// Read state
	//
	// MarkRead advances the user's read watermark to the given message and reports whether
	// it actually moved, with the receipt the other participant may see (DMReadResult). Never moves backwards, so a late mark from a second device cannot
	// resurrect messages the user has already read. A message id that isn't in this channel
	// is a no-op. The "moved" result gates the broadcast and the retraction push — without
	// it, clicking through the sidebar wakes every device of the user for nothing.
	MarkRead(ctx context.Context, userID, channelID, messageID string) (models.DMReadResult, error)
	// MarkReadLatest marks the whole conversation as read. The client often clears a DM it
	// has not loaded — from the sidebar, or "mark as read" — so it has no message to name.
	MarkReadLatest(ctx context.Context, userID, channelID string) (models.DMReadResult, error)
	// CountUnread returns the messages in the channel the user has not read, written by
	// the other participant. Read back AFTER a MarkRead rather than assumed to be zero —
	// a message can land between the client picking a watermark and the write landing.
	CountUnread(ctx context.Context, userID, channelID string) (int, error)
	// HasRead reports whether the user's watermark has passed this message. It is what a
	// deferred push consults before it fires: "the user read it" is PROVED here, never claimed
	// by a client. A message id that isn't in the channel reads as unread.
	HasRead(ctx context.Context, userID, channelID, messageID string) (bool, error)

	// Delivery state — the double tick.
	//
	// MarkDelivered advances how far the user's app has received the conversation, with the same
	// monotonic, "did it move" contract as MarkRead.
	MarkDelivered(ctx context.Context, userID, channelID, messageID string) (moved bool, err error)
	// MarkDeliveredLatest moves it to the newest message in the conversation — for an app that has
	// just connected and learned of new messages it has not downloaded yet.
	MarkDeliveredLatest(ctx context.Context, userID, channelID string) (moved bool, err error)
	// DeliveryMark is how far the user's app has received the conversation; nil before any report.
	// Reads deliberately play no part: the double tick must not tell the sender that their message
	// was read. The blue tick does, from ReadMessageIDs, and only for reads both sides share.
	DeliveryMark(ctx context.Context, userID, channelID string) (*models.DMDeliveryMark, error)
	// DeliveredMessageIDs returns which of messageIDs the user's app has received.
	DeliveredMessageIDs(ctx context.Context, userID, channelID string, messageIDs []string) (map[string]bool, error)
	// ReadMessageIDs returns which of messageIDs the user has read and lets the other participant know about.
	ReadMessageIDs(ctx context.Context, userID, channelID string, messageIDs []string) (map[string]bool, error)

	// Message operations
	GetMessages(ctx context.Context, channelID string, beforeID string, limit int) ([]models.DMMessage, error)
	GetMessageByID(ctx context.Context, id string) (*models.DMMessage, error)
	MessageInChannel(ctx context.Context, messageID, channelID string) (bool, error)
	// CreateMessage stores the message with its Attachments, all or nothing; ErrDuplicateClientNonce when its author
	// already used its nonce.
	CreateMessage(ctx context.Context, msg *models.DMMessage) error
	// CreateRequestMessage turns a never-requested DM pending (the author initiates) and stores the message, in one
	// transaction; ErrRequestStarted when another first message already did.
	CreateRequestMessage(ctx context.Context, msg *models.DMMessage) error
	// GetMessageByAuthorNonce returns the id and DM channel of the author's message with that
	// nonce, or pkg.ErrNotFound.
	GetMessageByAuthorNonce(ctx context.Context, userID, nonce string) (id, channelID string, err error)
	// MessageCreatePosition is MessageRepository.CreatePosition for a DM.
	MessageCreatePosition(ctx context.Context, channelID, messageID string) (models.ChangePosition, error)
	// UpdateMessage and PinMessage return the message as it is right after the change, files and reactions included.
	UpdateMessage(ctx context.Context, id string, req *models.UpdateDMMessageRequest) (*models.DMMessage, error)
	DeleteMessage(ctx context.Context, id string) (models.ChangePosition, error)
	// MessageChangeLogHead is a position no DM has changed after; read it before the page it belongs to.
	MessageChangeLogHead(ctx context.Context) (int64, error)
	MessageChanges(ctx context.Context, channelID string, after int64, limit int, creates bool) (*models.DMMessageChanges, error)

	// Reaction operations
	ToggleReaction(ctx context.Context, messageID, userID, emoji string) (*models.ReactionChange, error)
	GetReactionsByMessageIDs(ctx context.Context, messageIDs []string) (map[string][]models.ReactionGroup, error)

	// Pin operations
	PinMessage(ctx context.Context, messageID string) (*models.DMMessage, error)
	UnpinMessage(ctx context.Context, messageID string) (models.ChangePosition, error)
	GetPinnedMessages(ctx context.Context, channelID string) ([]models.DMMessage, error)

	// Attachment operations
	GetAttachmentsByMessageIDs(ctx context.Context, messageIDs []string) (map[string][]models.DMAttachment, error)

	// Search operations (FTS5 full-text search with pagination)
	SearchMessages(ctx context.Context, channelID string, query string, limit, offset int) ([]models.DMMessage, int, error)
}
