package services

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/ws"
)

// ─── Fakes ───

type fakeModerationStore struct {
	mu     sync.Mutex
	rows   map[string]models.VoiceModeration // serverID:userID
	writes int
}

func (f *fakeModerationStore) Set(_ context.Context, serverID, userID, _ string, change models.VoiceModerationChange) (models.VoiceModeration, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.rows == nil {
		f.rows = map[string]models.VoiceModeration{}
	}
	key := serverID + ":" + userID
	m := f.rows[key]
	if change.ServerMuted != nil {
		m.ServerMuted = *change.ServerMuted
	}
	if change.ServerDeafened != nil {
		m.ServerDeafened = *change.ServerDeafened
	}
	f.rows[key] = m
	f.writes++
	return m, nil
}

func (f *fakeModerationStore) ListByServer(context.Context, string) (map[string]models.VoiceModeration, error) {
	return nil, nil
}

func (f *fakeModerationStore) row(serverID, userID string) models.VoiceModeration {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.rows[serverID+":"+userID]
}

type fakeServerRoles map[string][]models.Role // serverID:userID

func (f fakeServerRoles) GetByUserIDAndServer(_ context.Context, userID, serverID string) ([]models.Role, error) {
	return f[serverID+":"+userID], nil
}

type fakeMembers map[string]bool // serverID:userID

func (f fakeMembers) IsMember(_ context.Context, serverID, userID string) (bool, error) {
	return f[serverID+":"+userID], nil
}

type fakeModerationSessions struct {
	mu        sync.Mutex
	targetSrv string
	targetErr error
	syncErr   error
	synced    []string // serverID:userID per SyncVoiceModeration call
}

func (f *fakeModerationSessions) ModerationTarget(context.Context, string, string) (string, error) {
	return f.targetSrv, f.targetErr
}

func (f *fakeModerationSessions) SyncVoiceModeration(_ context.Context, serverID, userID string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.synced = append(f.synced, serverID+":"+userID)
	return f.syncErr
}

type fakeServerHub struct {
	mu     sync.Mutex
	events []ws.Event
	to     []string
}

func (f *fakeServerHub) BroadcastToServer(serverID string, event ws.Event) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.events = append(f.events, event)
	f.to = append(f.to, serverID)
}

// ─── Fixture ───
//
// Server "s1": owner (owner role), mod (position 5, MuteMembers|DeafenMembers), muter (position 5,
// MuteMembers only), peer (position 5, MuteMembers), member (position 1, no moderation), and
// channelMod, whose only grant would be a channel override (none at server level). Server "s2":
// mod is a plain member there.

const modServer = "s1"

func moderationFixture() (*voiceModerationService, *fakeModerationStore, *fakeModerationSessions, *fakeServerHub) {
	role := func(id string, pos int, perms models.Permission) models.Role {
		return models.Role{ID: id, Position: pos, Permissions: perms}
	}
	everyone := role("everyone", 0, models.PermConnectVoice|models.PermSpeak)
	modPerms := models.PermMuteMembers | models.PermDeafenMembers
	roles := fakeServerRoles{
		"s1:owner":      {{ID: "own", IsOwner: true, Permissions: models.PermAll}},
		"s1:mod":        {everyone, role("mod", 5, modPerms)},
		"s1:muter":      {everyone, role("muter", 5, models.PermMuteMembers)},
		"s1:peer":       {everyone, role("peer", 5, models.PermMuteMembers)},
		"s1:member":     {everyone, role("regular", 1, 0)},
		"s1:channelMod": {everyone},
		"s2:mod":        {everyone},
		"s2:member":     {everyone},
	}
	members := fakeMembers{}
	for key := range roles {
		members[key] = true
	}
	store := &fakeModerationStore{}
	sessions := &fakeModerationSessions{}
	hub := &fakeServerHub{}
	svc := NewVoiceModerationService(store, roles, members, sessions, hub).(*voiceModerationService)
	return svc, store, sessions, hub
}

func mute(on bool) models.VoiceModerationChange {
	return models.VoiceModerationChange{ServerMuted: &on}
}
func deafen(on bool) models.VoiceModerationChange {
	return models.VoiceModerationChange{ServerDeafened: &on}
}

// ─── Authorization ───

func TestVoiceModeration_ShouldRefuse(t *testing.T) {
	tests := []struct {
		name     string
		server   string
		actor    string
		target   string
		change   models.VoiceModerationChange
		wantKind error
	}{
		{"a member without MuteMembers", modServer, "member", "peer", mute(true), pkg.ErrForbidden},
		{"a moderator whose grant is only a channel override", modServer, "channelMod", "member", mute(true), pkg.ErrForbidden},
		{"a moderator of another server", "s2", "mod", "member", mute(true), pkg.ErrForbidden},
		{"a deafen by someone with MuteMembers only", modServer, "muter", "member", deafen(true), pkg.ErrForbidden},
		{"an equal role", modServer, "muter", "peer", mute(true), pkg.ErrForbidden},
		{"a higher role", modServer, "member", "mod", mute(false), pkg.ErrForbidden},
		{"the owner", modServer, "mod", "owner", mute(true), pkg.ErrForbidden},
		{"someone who is not a member", modServer, "mod", "stranger", mute(true), pkg.ErrNotFound},
		{"an empty change", modServer, "mod", "member", models.VoiceModerationChange{}, pkg.ErrBadRequest},
		{"a moderator lifting a mute set on them", modServer, "mod", "mod", mute(false), pkg.ErrForbidden},
		{"a moderator lifting a deafen set on them", modServer, "mod", "mod", deafen(false), pkg.ErrForbidden},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// Arrange
			svc, store, sessions, hub := moderationFixture()

			// Act
			_, err := svc.Set(context.Background(), tt.server, tt.actor, tt.target, tt.change)

			// Assert: refused for the right reason, and nothing written, applied or announced.
			if !errors.Is(err, tt.wantKind) {
				t.Fatalf("err = %v, want %v", err, tt.wantKind)
			}
			if store.writes != 0 || len(sessions.synced) != 0 || len(hub.events) != 0 {
				t.Fatalf("refused, yet %d writes, %d syncs, %d events", store.writes, len(sessions.synced), len(hub.events))
			}
		})
	}
}

// ─── Legitimate paths ───

func TestVoiceModeration_ShouldApply(t *testing.T) {
	tests := []struct {
		name   string
		actor  string
		target string
		steps  []models.VoiceModerationChange
		want   models.VoiceModeration
	}{
		{"a mute by a moderator", "mod", "member", []models.VoiceModerationChange{mute(true)}, models.VoiceModeration{ServerMuted: true}},
		{"a deafen by a moderator", "mod", "member", []models.VoiceModerationChange{deafen(true)}, models.VoiceModeration{ServerDeafened: true}},
		{"a lift", "mod", "member", []models.VoiceModerationChange{mute(true), mute(false)}, models.VoiceModeration{}},
		{"a mute by someone with MuteMembers only", "muter", "member", []models.VoiceModerationChange{mute(true)}, models.VoiceModeration{ServerMuted: true}},
		{"the owner lifting their own mute (set before they owned the server)", "owner", "owner", []models.VoiceModerationChange{mute(false)}, models.VoiceModeration{}},
		{"the owner muting anyone", "owner", "mod", []models.VoiceModerationChange{mute(true)}, models.VoiceModeration{ServerMuted: true}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// Arrange
			svc, store, sessions, hub := moderationFixture()

			// Act
			var got models.VoiceModeration
			for _, step := range tt.steps {
				var err error
				if got, err = svc.Set(context.Background(), modServer, tt.actor, tt.target, step); err != nil {
					t.Fatalf("Set: %v", err)
				}
			}

			// Assert: stored, the session told to follow the row after each write, announced as stored.
			if got != tt.want || store.row(modServer, tt.target) != tt.want {
				t.Fatalf("returned %+v, stored %+v, want %+v", got, store.row(modServer, tt.target), tt.want)
			}
			if n := len(sessions.synced); n != len(tt.steps) || sessions.synced[n-1] != modServer+":"+tt.target {
				t.Fatalf("session syncs %v, want one per write for %s", sessions.synced, tt.target)
			}
			last := hub.events[len(hub.events)-1]
			data, ok := last.Data.(ws.VoiceModerationUpdateData)
			if last.Op != ws.OpVoiceModerationUpdate || !ok || hub.to[len(hub.to)-1] != modServer ||
				data.UserID != tt.target || data.ServerMuted != tt.want.ServerMuted || data.ServerDeafened != tt.want.ServerDeafened {
				t.Fatalf("announced %+v to %s, want %s's %+v to %s", last, hub.to[len(hub.to)-1], tt.target, tt.want, modServer)
			}
		})
	}
}

func TestVoiceModeration_SetInVoice(t *testing.T) {
	t.Run("should act in the server the target is in voice in", func(t *testing.T) {
		svc, store, _, _ := moderationFixture()
		svc.sessions.(*fakeModerationSessions).targetSrv = modServer

		if err := svc.SetInVoice(context.Background(), "mod", "member", mute(true)); err != nil {
			t.Fatalf("SetInVoice: %v", err)
		}

		if !store.row(modServer, "member").ServerMuted {
			t.Fatal("not stored in the target's server")
		}
	})

	t.Run("should answer as the voice service does when the target cannot be located", func(t *testing.T) {
		svc, store, _, _ := moderationFixture()
		notInVoice := fmt.Errorf("%w: target user is not in a voice channel", pkg.ErrBadRequest)
		svc.sessions.(*fakeModerationSessions).targetErr = notInVoice

		err := svc.SetInVoice(context.Background(), "mod", "member", mute(true))

		if !errors.Is(err, pkg.ErrBadRequest) || err.Error() != notInVoice.Error() {
			t.Fatalf("err = %v, want %v unchanged", err, notInVoice)
		}
		if store.writes != 0 {
			t.Fatal("written although the target could not be located")
		}
	})
}

// A session that could not follow is reported, but the write stands and the server is told: setting it
// again is safe, and members' lists must not show a flag the store no longer holds.
func TestVoiceModeration_ShouldReportASessionThatDidNotFollow(t *testing.T) {
	svc, store, sessions, hub := moderationFixture()
	sessions.syncErr = errors.New("database is locked")

	_, err := svc.Set(context.Background(), modServer, "mod", "member", mute(true))

	if err == nil {
		t.Fatal("a session that did not follow was reported as applied")
	}
	if !store.row(modServer, "member").ServerMuted || len(hub.events) != 1 {
		t.Fatalf("stored %+v, %d events; want stored and announced", store.row(modServer, "member"), len(hub.events))
	}
}
