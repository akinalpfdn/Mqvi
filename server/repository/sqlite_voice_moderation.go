package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
)

type sqliteVoiceModerationRepo struct {
	db database.TxQuerier
}

func NewSQLiteVoiceModerationRepo(db database.TxQuerier) VoiceModerationRepository {
	return &sqliteVoiceModerationRepo{db: db}
}

func (r *sqliteVoiceModerationRepo) Get(ctx context.Context, serverID, userID string) (models.VoiceModeration, error) {
	var m models.VoiceModeration
	err := r.db.QueryRowContext(ctx,
		`SELECT server_muted, server_deafened FROM voice_moderation WHERE server_id = ? AND user_id = ?`,
		serverID, userID,
	).Scan(&m.ServerMuted, &m.ServerDeafened)
	if errors.Is(err, sql.ErrNoRows) {
		return models.VoiceModeration{}, nil
	}
	if err != nil {
		return models.VoiceModeration{}, fmt.Errorf("get voice moderation of %s in %s: %w", userID, serverID, err)
	}
	return m, nil
}

// Set upserts the named flags (a nil field keeps the stored value) and reads back what the write left,
// so two moderators acting at once each get the row their own statement produced. A row with no flag
// left is deleted; the delete re-checks both flags, so a concurrent set between the two statements stays.
func (r *sqliteVoiceModerationRepo) Set(ctx context.Context, serverID, userID, actorID string, change models.VoiceModerationChange) (models.VoiceModeration, error) {
	var m models.VoiceModeration
	err := r.db.QueryRowContext(ctx, `
		INSERT INTO voice_moderation (server_id, user_id, server_muted, server_deafened, updated_by, updated_at)
		VALUES (?, ?, COALESCE(?, 0), COALESCE(?, 0), ?, CURRENT_TIMESTAMP)
		ON CONFLICT(server_id, user_id) DO UPDATE SET
			server_muted    = COALESCE(?, voice_moderation.server_muted),
			server_deafened = COALESCE(?, voice_moderation.server_deafened),
			updated_by      = excluded.updated_by,
			updated_at      = CURRENT_TIMESTAMP
		RETURNING server_muted, server_deafened`,
		serverID, userID, change.ServerMuted, change.ServerDeafened, actorID,
		change.ServerMuted, change.ServerDeafened,
	).Scan(&m.ServerMuted, &m.ServerDeafened)
	if err != nil {
		return models.VoiceModeration{}, fmt.Errorf("set voice moderation of %s in %s: %w", userID, serverID, err)
	}

	if !m.Any() {
		if _, err := r.db.ExecContext(ctx,
			`DELETE FROM voice_moderation WHERE server_id = ? AND user_id = ? AND server_muted = 0 AND server_deafened = 0`,
			serverID, userID,
		); err != nil {
			return models.VoiceModeration{}, fmt.Errorf("clear voice moderation of %s in %s: %w", userID, serverID, err)
		}
	}
	return m, nil
}

func (r *sqliteVoiceModerationRepo) ListByServer(ctx context.Context, serverID string) (map[string]models.VoiceModeration, error) {
	// Current members only: the row of someone who left is kept for their return, not shown to others.
	rows, err := r.db.QueryContext(ctx,
		`SELECT vm.user_id, vm.server_muted, vm.server_deafened FROM voice_moderation vm
		 JOIN server_members sm ON sm.server_id = vm.server_id AND sm.user_id = vm.user_id
		 WHERE vm.server_id = ? AND (vm.server_muted = 1 OR vm.server_deafened = 1)`,
		serverID,
	)
	if err != nil {
		return nil, fmt.Errorf("list voice moderation in %s: %w", serverID, err)
	}
	defer rows.Close()

	out := make(map[string]models.VoiceModeration)
	for rows.Next() {
		var userID string
		var m models.VoiceModeration
		if err := rows.Scan(&userID, &m.ServerMuted, &m.ServerDeafened); err != nil {
			return nil, fmt.Errorf("scan voice moderation in %s: %w", serverID, err)
		}
		out[userID] = m
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read voice moderation in %s: %w", serverID, err)
	}
	return out, nil
}
