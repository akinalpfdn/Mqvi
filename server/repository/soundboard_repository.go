package repository

import (
	"context"

	"github.com/akinalp/mqvi/models"
)

type SoundboardRepository interface {
	Create(ctx context.Context, sound *models.SoundboardSound) error
	GetByID(ctx context.Context, id string) (*models.SoundboardSound, error)
	ListByServer(ctx context.Context, serverID string) ([]models.SoundboardSound, error)
	// ListForUser returns the sounds of every server the user is a member of, grouped by server.
	ListForUser(ctx context.Context, userID string) ([]models.SoundboardSound, error)
	// Update writes only what the change carries.
	Update(ctx context.Context, id string, change *models.UpdateSoundboardSoundRequest) error
	// Delete returns ErrNotFound when the sound is already gone.
	Delete(ctx context.Context, id string) error
	CountByServer(ctx context.Context, serverID string) (int, error)
}
