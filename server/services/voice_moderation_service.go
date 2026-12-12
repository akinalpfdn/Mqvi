package services

import (
	"context"
	"fmt"
	"log"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/ws"
)

// VoiceModerationService applies and lifts members' server mute and server deafen. The stored row
// (voice_moderation) is the source of truth and outlives voice sessions and membership; a live voice
// session follows it.
type VoiceModerationService interface {
	// Set applies the change to targetID in serverID on actorID's authority and returns the flags
	// as stored afterwards.
	Set(ctx context.Context, serverID, actorID, targetID string, change models.VoiceModerationChange) (models.VoiceModeration, error)
	// SetInVoice is Set for the server targetID is in voice in (the voice UI's request names no server).
	SetInVoice(ctx context.Context, actorID, targetID string, change models.VoiceModerationChange) error
	// List returns the server's members with a flag set, by user id.
	List(ctx context.Context, serverID string) (map[string]models.VoiceModeration, error)
}

// voiceModerationSessions is the voice service as moderation needs it.
type voiceModerationSessions interface {
	ModerationTarget(ctx context.Context, actorID, targetID string) (string, error)
	SyncVoiceModeration(ctx context.Context, serverID, userID string) error
}

// voiceModerationReader is the store as the voice service reads it.
type voiceModerationReader interface {
	Get(ctx context.Context, serverID, userID string) (models.VoiceModeration, error)
}

type voiceModerationStore interface {
	Set(ctx context.Context, serverID, userID, actorID string, change models.VoiceModerationChange) (models.VoiceModeration, error)
	ListByServer(ctx context.Context, serverID string) (map[string]models.VoiceModeration, error)
}

type memberRolesGetter interface {
	GetByUserIDAndServer(ctx context.Context, userID, serverID string) ([]models.Role, error)
}

type memberChecker interface {
	IsMember(ctx context.Context, serverID, userID string) (bool, error)
}

type serverBroadcaster interface {
	BroadcastToServer(serverID string, event ws.Event)
}

type voiceModerationService struct {
	store    voiceModerationStore
	roles    memberRolesGetter
	members  memberChecker
	sessions voiceModerationSessions
	hub      serverBroadcaster
}

func NewVoiceModerationService(store voiceModerationStore, roles memberRolesGetter, members memberChecker,
	sessions voiceModerationSessions, hub serverBroadcaster) VoiceModerationService {
	return &voiceModerationService{store: store, roles: roles, members: members, sessions: sessions, hub: hub}
}

func (s *voiceModerationService) Set(ctx context.Context, serverID, actorID, targetID string, change models.VoiceModerationChange) (models.VoiceModeration, error) {
	if change.IsEmpty() {
		return models.VoiceModeration{}, fmt.Errorf("%w: nothing to change", pkg.ErrBadRequest)
	}
	if err := s.authorize(ctx, serverID, actorID, targetID, change); err != nil {
		return models.VoiceModeration{}, err
	}

	stored, err := s.store.Set(ctx, serverID, targetID, actorID, change)
	if err != nil {
		return models.VoiceModeration{}, fmt.Errorf("store voice moderation: %w", err)
	}
	// The session re-reads the row rather than taking stored: with two moderators acting at once the
	// later read wins, whatever order these calls finish in (SyncVoiceModeration).
	syncErr := s.sessions.SyncVoiceModeration(ctx, serverID, targetID)

	s.hub.BroadcastToServer(serverID, ws.Event{
		Op: ws.OpVoiceModerationUpdate,
		Data: ws.VoiceModerationUpdateData{
			ServerID: serverID, UserID: targetID,
			ServerMuted: stored.ServerMuted, ServerDeafened: stored.ServerDeafened,
		},
	})
	log.Printf("[voice] %s set voice moderation of %s in %s: muted=%v deafened=%v",
		actorID, targetID, serverID, stored.ServerMuted, stored.ServerDeafened)
	if syncErr != nil {
		// Stored and announced; the live session did not follow. Setting it again is safe.
		return stored, fmt.Errorf("voice moderation stored but not applied to the voice session: %w", syncErr)
	}
	return stored, nil
}

func (s *voiceModerationService) SetInVoice(ctx context.Context, actorID, targetID string, change models.VoiceModerationChange) error {
	serverID, err := s.sessions.ModerationTarget(ctx, actorID, targetID)
	if err != nil {
		return err
	}
	_, err = s.Set(ctx, serverID, actorID, targetID, change)
	return err
}

func (s *voiceModerationService) List(ctx context.Context, serverID string) (map[string]models.VoiceModeration, error) {
	flags, err := s.store.ListByServer(ctx, serverID)
	if err != nil {
		return nil, fmt.Errorf("list voice moderation: %w", err)
	}
	return flags, nil
}

// authorize: server-level (role) permission for each flag changed, the target a member, and the kick/ban
// hierarchy. The effect is server-wide, so a channel override cannot grant it. Nobody outranks themselves,
// so a member cannot lift a mute set on them; only the owner, whom nobody else may act on, changes their own.
func (s *voiceModerationService) authorize(ctx context.Context, serverID, actorID, targetID string, change models.VoiceModerationChange) error {
	actorRoles, err := s.roles.GetByUserIDAndServer(ctx, actorID, serverID)
	if err != nil {
		return fmt.Errorf("get roles of %s in %s: %w", actorID, serverID, err)
	}
	perms := foldBasePermissions(actorRoles)
	if change.ServerMuted != nil && !perms.Has(models.PermMuteMembers) {
		return fmt.Errorf("%w: mute members permission required", pkg.ErrForbidden)
	}
	if change.ServerDeafened != nil && !perms.Has(models.PermDeafenMembers) {
		return fmt.Errorf("%w: deafen members permission required", pkg.ErrForbidden)
	}

	isMember, err := s.members.IsMember(ctx, serverID, targetID)
	if err != nil {
		return fmt.Errorf("check membership of %s in %s: %w", targetID, serverID, err)
	}
	if !isMember {
		return fmt.Errorf("%w: user is not a member of this server", pkg.ErrNotFound)
	}

	if actorID == targetID {
		if models.HasOwnerRole(actorRoles) {
			return nil
		}
		return fmt.Errorf("%w: you cannot change your own server mute or deafen", pkg.ErrForbidden)
	}
	targetRoles, err := s.roles.GetByUserIDAndServer(ctx, targetID, serverID)
	if err != nil {
		return fmt.Errorf("get roles of %s in %s: %w", targetID, serverID, err)
	}
	if models.HasOwnerRole(targetRoles) {
		return fmt.Errorf("%w: the server owner cannot be server muted or deafened", pkg.ErrForbidden)
	}
	return requireOutranks(actorRoles, targetRoles)
}
