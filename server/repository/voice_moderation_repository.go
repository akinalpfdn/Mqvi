package repository

import (
	"context"

	"github.com/akinalp/mqvi/models"
)

// VoiceModerationRepository stores members' server mute and server deafen (voice_moderation).
type VoiceModerationRepository interface {
	// Get returns the user's flags in the server; the zero value when none is set.
	Get(ctx context.Context, serverID, userID string) (models.VoiceModeration, error)
	// Set applies the change in one statement and returns the flags as that write left them.
	Set(ctx context.Context, serverID, userID, actorID string, change models.VoiceModerationChange) (models.VoiceModeration, error)
	// ListByServer returns the server's current members with a flag set, by user id.
	ListByServer(ctx context.Context, serverID string) (map[string]models.VoiceModeration, error)
}
