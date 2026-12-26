package repository

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/google/uuid"
)

type sqliteSoundboardRepo struct {
	db *sql.DB
}

func NewSQLiteSoundboardRepo(db *sql.DB) SoundboardRepository {
	return &sqliteSoundboardRepo{db: db}
}

func (r *sqliteSoundboardRepo) Create(ctx context.Context, sound *models.SoundboardSound) error {
	if sound.ID == "" {
		sound.ID = uuid.New().String()
	}
	if sound.CreatedAt.IsZero() {
		sound.CreatedAt = time.Now().UTC()
	}

	_, err := r.db.ExecContext(ctx,
		`INSERT INTO soundboard_sounds (id, server_id, name, emoji, file_url, file_size, duration_ms, uploaded_by, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		sound.ID, sound.ServerID, sound.Name, sound.Emoji, sound.FileURL,
		sound.FileSize, sound.DurationMs, sound.UploadedBy, sound.CreatedAt.Format(time.RFC3339Nano),
	)
	return err
}

func (r *sqliteSoundboardRepo) GetByID(ctx context.Context, id string) (*models.SoundboardSound, error) {
	row := r.db.QueryRowContext(ctx,
		`SELECT s.id, s.server_id, s.name, s.emoji, s.file_url, s.file_size, s.duration_ms, s.uploaded_by, s.created_at,
		        u.username, COALESCE(u.display_name, u.username)
		 FROM soundboard_sounds s
		 JOIN users u ON u.id = s.uploaded_by
		 WHERE s.id = ?`, id)

	var s models.SoundboardSound
	var createdAt string
	err := row.Scan(&s.ID, &s.ServerID, &s.Name, &s.Emoji, &s.FileURL, &s.FileSize,
		&s.DurationMs, &s.UploadedBy, &createdAt, &s.UploaderUsername, &s.UploaderDisplayName)
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("%w: sound not found", pkg.ErrNotFound)
	}
	if err != nil {
		return nil, err
	}
	s.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdAt)
	return &s, nil
}

func (r *sqliteSoundboardRepo) ListByServer(ctx context.Context, serverID string) ([]models.SoundboardSound, error) {
	rows, err := r.db.QueryContext(ctx,
		`SELECT s.id, s.server_id, s.name, s.emoji, s.file_url, s.file_size, s.duration_ms, s.uploaded_by, s.created_at,
		        u.username, COALESCE(u.display_name, u.username)
		 FROM soundboard_sounds s
		 JOIN users u ON u.id = s.uploaded_by
		 WHERE s.server_id = ?
		 ORDER BY s.name ASC`, serverID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var sounds []models.SoundboardSound
	for rows.Next() {
		var s models.SoundboardSound
		var createdAt string
		if err := rows.Scan(&s.ID, &s.ServerID, &s.Name, &s.Emoji, &s.FileURL, &s.FileSize,
			&s.DurationMs, &s.UploadedBy, &createdAt, &s.UploaderUsername, &s.UploaderDisplayName); err != nil {
			return nil, err
		}
		s.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdAt)
		sounds = append(sounds, s)
	}
	return sounds, rows.Err()
}

// ListForUser returns the sounds of every server the user is a member of, so the panel can
// stack them the way Discord does. Soft-deleted servers are excluded: their sounds are still
// on disk (the tombstone reclaims them later) but the server is gone as far as the user is
// concerned. Ordered by server so the client can group without sorting.
func (r *sqliteSoundboardRepo) ListForUser(ctx context.Context, userID string) ([]models.SoundboardSound, error) {
	rows, err := r.db.QueryContext(ctx,
		`SELECT s.id, s.server_id, s.name, s.emoji, s.file_url, s.file_size, s.duration_ms, s.uploaded_by, s.created_at,
		        u.username, COALESCE(u.display_name, u.username),
		        EXISTS (
		            SELECT 1 FROM user_roles ur
		            JOIN roles r ON r.id = ur.role_id AND r.server_id = ur.server_id
		            WHERE ur.user_id = sm.user_id AND ur.server_id = sm.server_id AND (r.permissions & ?) != 0
		        )
		 FROM soundboard_sounds s
		 JOIN users u ON u.id = s.uploaded_by
		 JOIN server_members sm ON sm.server_id = s.server_id AND sm.user_id = ?
		 JOIN servers srv ON srv.id = s.server_id AND srv.deleted_at IS NULL
		 ORDER BY s.server_id ASC, s.name ASC`, models.PermUseSoundboard|models.PermAdmin, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var sounds []models.SoundboardSound
	for rows.Next() {
		var s models.SoundboardSound
		var createdAt string
		if err := rows.Scan(&s.ID, &s.ServerID, &s.Name, &s.Emoji, &s.FileURL, &s.FileSize,
			&s.DurationMs, &s.UploadedBy, &createdAt, &s.UploaderUsername, &s.UploaderDisplayName, &s.CanUseInCall); err != nil {
			return nil, err
		}
		s.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdAt)
		sounds = append(sounds, s)
	}
	return sounds, rows.Err()
}

func (r *sqliteSoundboardRepo) Update(ctx context.Context, id string, change *models.UpdateSoundboardSoundRequest) error {
	_, err := r.db.ExecContext(ctx,
		`UPDATE soundboard_sounds SET name = COALESCE(?, name), emoji = COALESCE(?, emoji) WHERE id = ?`,
		change.Name, change.Emoji, id)
	return err
}

func (r *sqliteSoundboardRepo) Delete(ctx context.Context, id string) error {
	result, err := r.db.ExecContext(ctx, `DELETE FROM soundboard_sounds WHERE id = ?`, id)
	if err != nil {
		return err
	}
	deleted, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if deleted == 0 {
		return pkg.ErrNotFound
	}
	return nil
}

func (r *sqliteSoundboardRepo) CountByServer(ctx context.Context, serverID string) (int, error) {
	var count int
	err := r.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM soundboard_sounds WHERE server_id = ?`, serverID).Scan(&count)
	return count, err
}
