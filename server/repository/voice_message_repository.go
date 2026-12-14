package repository

import (
	"context"

	"github.com/akinalp/mqvi/models"
)

// VoiceMessageRepository — ephemeral chat for active voice channel sessions.
type VoiceMessageRepository interface {
	RecoverBefore(ctx context.Context, cutoff int64) error
	CreateComplete(ctx context.Context, message *models.VoiceMessage) (*models.VoiceMessage, error)
	RemoveWithFiles(ctx context.Context, channelID string, session int64, messageID string) ([]string, error)
	QueueFile(ctx context.Context, url string) error
	FileRemoved(ctx context.Context, url string) error
	GetByID(ctx context.Context, id string) (*models.VoiceMessage, error)
	GetByChannelID(ctx context.Context, channelID string, session, before int64, limit int) ([]models.VoiceMessage, error)
	UpdateContent(ctx context.Context, id, content string) error
	SetReaction(ctx context.Context, messageID, userID, emoji string, active bool) error
	Reactions(ctx context.Context, messageIDs []string) (map[string][]models.ReactionGroup, error)

	GetAttachmentsByMessageIDs(ctx context.Context, messageIDs []string) (map[string][]models.VoiceMessageAttachment, error)
}
