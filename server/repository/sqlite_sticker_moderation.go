package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

// ErrStickerMoved: another admin's restore came between the copy and the removal. Nothing was changed.
var ErrStickerMoved = fmt.Errorf("%w: the sticker has moved", pkg.ErrConflict)

// StickerModerationRepository is what an admin does to a picture that other people keep.
type StickerModerationRepository interface {
	// ReportedUsage answers how many keep a report's sticker and how many messages are it.
	ReportedUsage(ctx context.Context, reportID string) (*models.StickerUsage, error)
	Reported(ctx context.Context, reportID string) (*models.ReportedSticker, error)
	// RemoveReported takes a report's sticker down and resolves the report, all or nothing. ErrStickerMoved when the
	// sticker can be seen at another address than the copied one. The caller deletes the file everybody could open.
	RemoveReported(ctx context.Context, reportID, adminID string, kept models.StickerCopy) (*models.StickerRemoval, error)
	// ListRemoved leaves out what was deleted for good.
	ListRemoved(ctx context.Context, limit, offset int) ([]models.RemovedSticker, int, error)
	// RemovedFile, Restore and Purge answer pkg.ErrNotFound for what is not taken down, or deleted for good.
	RemovedFile(ctx context.Context, stickerID string) (string, error)
	// Restore shows the sticker again in the messages that are it, from fileURL. Nobody has it saved. It answers the file to
	// delete, the one that admins saw.
	Restore(ctx context.Context, stickerID, fileURL string) (string, error)
	// Purge keeps only the block. It answers the file to delete.
	Purge(ctx context.Context, stickerID string) (string, error)
}

type sqliteStickerModerationRepo struct{ db database.TxQuerier }

func NewSQLiteStickerModerationRepo(db database.TxQuerier) StickerModerationRepository {
	return &sqliteStickerModerationRepo{db: db}
}

func reportedSticker(ctx context.Context, db database.TxQuerier, reportID string) (*models.ReportedSticker, error) {
	var id, url sql.NullString
	var removed bool
	err := db.QueryRowContext(ctx, `
		SELECT f.id, f.file_url, f.removed_at IS NOT NULL
		FROM reports r LEFT JOIN sticker_files f ON f.id = r.sticker_id WHERE r.id = ?`, reportID).Scan(&id, &url, &removed)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("%w: report %s", pkg.ErrNotFound, reportID)
	}
	if err != nil {
		return nil, fmt.Errorf("read the reported sticker: %w", err)
	}
	if !id.Valid {
		return nil, fmt.Errorf("%w: the report is not about a sticker", pkg.ErrBadRequest)
	}
	return &models.ReportedSticker{ID: id.String, FileURL: url.String, Removed: removed}, nil
}

func (r *sqliteStickerModerationRepo) Reported(ctx context.Context, reportID string) (*models.ReportedSticker, error) {
	return reportedSticker(ctx, r.db, reportID)
}

func stickerUsage(ctx context.Context, db database.TxQuerier, stickerID string) (models.StickerUsage, error) {
	var usage models.StickerUsage
	err := db.QueryRowContext(ctx, `
		SELECT (SELECT count(*) FROM sticker_saved WHERE sticker_id = ?1),
		       (SELECT count(*) FROM messages WHERE sticker_id = ?1) + (SELECT count(*) FROM dm_messages WHERE sticker_id = ?1)
		         + (SELECT count(*) FROM group_dm_messages WHERE sticker_id = ?1)`, stickerID).Scan(&usage.KeptBy, &usage.Messages)
	if err != nil {
		return usage, fmt.Errorf("count the sticker's uses: %w", err)
	}
	return usage, nil
}

func (r *sqliteStickerModerationRepo) ReportedUsage(ctx context.Context, reportID string) (*models.StickerUsage, error) {
	sticker, err := reportedSticker(ctx, r.db, reportID)
	if err != nil {
		return nil, err
	}
	usage, err := stickerUsage(ctx, r.db, sticker.ID)
	if err != nil {
		return nil, err
	}
	return &usage, nil
}

func (r *sqliteStickerModerationRepo) RemoveReported(ctx context.Context, reportID, adminID string, kept models.StickerCopy) (*models.StickerRemoval, error) {
	removal := &models.StickerRemoval{Changes: map[string]models.StickerChange{}}
	err := database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		sticker, err := reportedSticker(ctx, tx, reportID)
		if err != nil {
			return err
		}
		if !sticker.Removed && sticker.FileURL != kept.Of {
			return ErrStickerMoved
		}
		if removal.Usage, err = stickerUsage(ctx, tx, sticker.ID); err != nil {
			return err
		}
		err = changeOne(ctx, tx, pkg.ErrNotFound, `
			UPDATE sticker_files SET removed_at = CURRENT_TIMESTAMP, removed_by = ?1, removed_for = ?2,
			       file_url = iif(?4, file_url, ?3), purged_at = iif(?4, CURRENT_TIMESTAMP, NULL)
			WHERE id = ?5 AND removed_at IS NULL`, adminID, reportID, kept.URL, kept.FileGone, sticker.ID)
		switch {
		case errors.Is(err, pkg.ErrNotFound):
			// Another admin, or a second press: only the report is left to close.
		case err != nil:
			return err
		default:
			removal.Done, removal.FileURL = true, sticker.FileURL
			if err := takeFromEveryone(ctx, tx, sticker.ID, removal.Changes); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE reports SET status = ?, resolved_by = ?, resolved_at = datetime('now')
			WHERE id = ? AND status IN (?, ?)`,
			models.ReportStatusResolved, adminID, reportID, models.ReportStatusPending, models.ReportStatusReviewed); err != nil {
			return fmt.Errorf("resolve report %s: %w", reportID, err)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return removal, nil
}

// takeFromEveryone empties every place a removed picture could be sent from. The triggers give back the charge and count
// the libraries' revisions; the cascade takes it out of the packs.
func takeFromEveryone(ctx context.Context, tx *sql.Tx, stickerID string, changes map[string]models.StickerChange) error {
	keepers, err := stringColumn(ctx, tx, `SELECT user_id FROM sticker_saved WHERE sticker_id = ?`, stickerID)
	if err != nil {
		return err
	}
	for _, user := range keepers {
		from, err := libraryRevision(ctx, tx, user)
		if err != nil {
			return err
		}
		changes[user] = models.StickerChange{From: from}
	}
	for _, q := range []string{
		`DELETE FROM sticker_saved WHERE sticker_id = ?`,
		`DELETE FROM sticker_outgoing WHERE sticker_id = ?`,
		`DELETE FROM sticker_recents WHERE sticker_id = ?`,
	} {
		if _, err := tx.ExecContext(ctx, q, stickerID); err != nil {
			return fmt.Errorf("take the sticker from its users: %w", err)
		}
	}
	for user, change := range changes {
		if change.To, err = libraryRevision(ctx, tx, user); err != nil {
			return err
		}
		changes[user] = change
	}
	return nil
}

func (r *sqliteStickerModerationRepo) ListRemoved(ctx context.Context, limit, offset int) ([]models.RemovedSticker, int, error) {
	limit = min(max(limit, 1), 100)
	var total int
	if err := r.db.QueryRowContext(ctx, `SELECT count(*) FROM sticker_files WHERE removed_at IS NOT NULL AND purged_at IS NULL`).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("count removed stickers: %w", err)
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT f.id, f.file_url, f.width, f.height, f.animated, strftime('%Y-%m-%dT%H:%M:%SZ', f.removed_at), admin.username, r.id, r.reason, r.description, reported.username
		FROM sticker_files f
		LEFT JOIN users admin ON admin.id = f.removed_by
		LEFT JOIN reports r ON r.id = f.removed_for
		LEFT JOIN users reported ON reported.id = r.reported_user_id
		WHERE f.removed_at IS NOT NULL AND f.purged_at IS NULL
		ORDER BY f.removed_at DESC, f.id LIMIT ? OFFSET ?`, limit, offset)
	if err != nil {
		return nil, 0, fmt.Errorf("list removed stickers: %w", err)
	}
	defer rows.Close()
	out := []models.RemovedSticker{}
	for rows.Next() {
		var s models.RemovedSticker
		if err := rows.Scan(&s.ID, &s.FileURL, &s.Width, &s.Height, &s.Animated, &s.RemovedAt, &s.RemovedBy, &s.ReportID, &s.Reason, &s.Description, &s.ReportedUsername); err != nil {
			return nil, 0, fmt.Errorf("scan removed sticker: %w", err)
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("iterate removed stickers: %w", err)
	}
	return out, total, nil
}

const takenDown = ` WHERE id = ? AND removed_at IS NOT NULL AND purged_at IS NULL`

func (r *sqliteStickerModerationRepo) RemovedFile(ctx context.Context, stickerID string) (string, error) {
	return r.fileOf(ctx, `SELECT file_url FROM sticker_files`+takenDown, stickerID)
}

func (r *sqliteStickerModerationRepo) Purge(ctx context.Context, stickerID string) (string, error) {
	return r.fileOf(ctx, `UPDATE sticker_files SET purged_at = CURRENT_TIMESTAMP`+takenDown+` RETURNING file_url`, stickerID)
}

func (r *sqliteStickerModerationRepo) fileOf(ctx context.Context, query, stickerID string) (string, error) {
	var url string
	err := r.db.QueryRowContext(ctx, query, stickerID).Scan(&url)
	if errors.Is(err, sql.ErrNoRows) {
		return "", stickerNotFound()
	}
	if err != nil {
		return "", fmt.Errorf("read a removed sticker: %w", err)
	}
	return url, nil
}

func (r *sqliteStickerModerationRepo) Restore(ctx context.Context, stickerID, fileURL string) (kept string, err error) {
	err = database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		if kept, err = (&sqliteStickerModerationRepo{db: tx}).RemovedFile(ctx, stickerID); err != nil {
			return err
		}
		return changeOne(ctx, tx, stickerNotFound(), `
			UPDATE sticker_files SET removed_at = NULL, removed_by = NULL, removed_for = NULL, file_url = ?`+takenDown, fileURL, stickerID)
	})
	return kept, err
}
