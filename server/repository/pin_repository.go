package repository

import (
	"context"

	"github.com/akinalp/mqvi/models"
)

// PinRepository defines data access for pinned messages.
type PinRepository interface {
	GetByChannelID(ctx context.Context, channelID string) ([]models.PinnedMessageWithDetails, error)
	// Pin stores the pin and returns the message as it is right after it.
	Pin(ctx context.Context, pin *models.PinnedMessage) (*models.Message, error)
	Unpin(ctx context.Context, messageID string) (models.ChangePosition, error)
	IsPinned(ctx context.Context, messageID string) (bool, error)
	CountByChannelID(ctx context.Context, channelID string) (int, error)
}
