package repository

import (
	"context"

	"github.com/akinalp/mqvi/models"
)

// ReadStateRepository defines data access for channel read states.
type ReadStateRepository interface {
	Upsert(ctx context.Context, userID, channelID, messageID string) error
	GetUnreadCounts(ctx context.Context, userID, serverID string) ([]models.UnreadInfo, error)
	// MarkAllRead marks all text channels in a server as read (upserts each channel's latest message).
	MarkAllRead(ctx context.Context, userID, serverID string) error
	// IncrementUnreadCounts bumps unread_count for every user with a channel_reads
	// row in the channel, excluding the author. Skipping users without a row is
	// intentional — their count falls back to COUNT(*) until they open the channel.
	IncrementUnreadCounts(ctx context.Context, channelID, excludeUserID string) error
	// PrepareMessageDelete lowers the unread count of every reader who had the message counted and moves read marks
	// off it. It must run in the deleting transaction, before the DELETE.
	PrepareMessageDelete(ctx context.Context, messageID string) error
	// PrepareAuthorMessagesDelete does the same for every channel message of the author.
	PrepareAuthorMessagesDelete(ctx context.Context, authorID string) error
	// SetMentionSeen advances the per-channel mention watermark to the given message's
	// created_at. Idempotent: never moves the watermark backwards.
	SetMentionSeen(ctx context.Context, userID, channelID, mentionMessageID string) error
}
