package repository

import (
	"context"

	"github.com/akinalp/mqvi/models"
)

// VoiceMessageRepository — ephemeral chat for active voice channel sessions.
type VoiceMessageRepository interface {
	Create(ctx context.Context, message *models.VoiceMessage) error
	GetByID(ctx context.Context, id string) (*models.VoiceMessage, error)
	GetByChannelID(ctx context.Context, channelID string, session, before int64, limit int) ([]models.VoiceMessage, error)
	UpdateContent(ctx context.Context, id, content string) error
	Delete(ctx context.Context, id string) error
	DeleteByChannel(ctx context.Context, channelID string, session int64) error
	AttachmentURLs(ctx context.Context, channelID string, session int64) ([]string, error)
	SetReaction(ctx context.Context, messageID, userID, emoji string, active bool) error
	Reactions(ctx context.Context, messageIDs []string) (map[string][]models.ReactionGroup, error)

	CreateAttachment(ctx context.Context, attachment *models.VoiceMessageAttachment) error
	GetAttachmentsByMessageIDs(ctx context.Context, messageIDs []string) (map[string][]models.VoiceMessageAttachment, error)
}
