package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

// messageStickerColumns and messageStickerJoin add a message's sticker to a query whose message is m.
const (
	messageStickerColumns = `st.id, st.file_url, st.width, st.height, st.animated, st.removed_at IS NOT NULL`
	messageStickerJoin    = `LEFT JOIN sticker_files st ON st.id = m.sticker_id`
)

// scannedSticker receives messageStickerColumns, all NULL for a message that is no sticker.
type scannedSticker struct {
	id, url           sql.NullString
	width, height     sql.NullInt64
	animated, removed sql.NullBool
}

func (s *scannedSticker) dest() []any {
	return []any{&s.id, &s.url, &s.width, &s.height, &s.animated, &s.removed}
}

func (s *scannedSticker) sticker() *models.MessageSticker {
	if !s.id.Valid {
		return nil
	}
	sticker := &models.MessageSticker{
		ID: s.id.String, FileURL: s.url.String, Width: int(s.width.Int64), Height: int(s.height.Int64),
		Animated: s.animated.Bool, Removed: s.removed.Bool,
	}
	if sticker.Removed {
		sticker.FileURL = ""
	}
	return sticker
}

// claimSticker checks, in the transaction that stores the message, that its author saved the sticker or handed it over to
// send, fills it in and marks it used. Nil for a message that is no sticker. One answer for every refusal: an id tells nothing about itself.
// A bad request on purpose: clients read a 403 or 404 on a send as having lost the conversation.
func claimSticker(ctx context.Context, tx *sql.Tx, userID string, sticker *models.MessageSticker) error {
	if sticker == nil {
		return nil
	}
	err := tx.QueryRowContext(ctx, `
		SELECT f.file_url, f.width, f.height, f.animated FROM sticker_files f
		WHERE f.id = ?1 AND f.removed_at IS NULL
		  AND (EXISTS (SELECT 1 FROM sticker_saved s WHERE s.user_id = ?2 AND s.sticker_id = f.id)
		       OR EXISTS (SELECT 1 FROM sticker_outgoing o WHERE o.user_id = ?2 AND o.sticker_id = f.id))`, sticker.ID, userID).
		Scan(&sticker.FileURL, &sticker.Width, &sticker.Height, &sticker.Animated)
	if errors.Is(err, sql.ErrNoRows) {
		return pkg.WithCode(fmt.Errorf("%w: you do not have this sticker", pkg.ErrBadRequest), pkg.CodeStickerUnavailable)
	}
	if err != nil {
		return fmt.Errorf("read the sticker to send: %w", err)
	}
	// One that is not kept has no place in the picker and must not push another out of it.
	// Always later than the last one, also within the same millisecond.
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO sticker_recents (user_id, sticker_id, used_at)
		SELECT ?1, ?2, max(?3, coalesce((SELECT max(used_at) + 1 FROM sticker_recents WHERE user_id = ?1), 0))
		WHERE EXISTS (SELECT 1 FROM sticker_saved WHERE user_id = ?1 AND sticker_id = ?2)
		ON CONFLICT(user_id, sticker_id) DO UPDATE SET used_at = excluded.used_at`,
		userID, sticker.ID, time.Now().UnixMilli()); err != nil {
		return fmt.Errorf("mark the sticker used: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM sticker_recents WHERE user_id = ?1 AND sticker_id NOT IN (
			SELECT sticker_id FROM sticker_recents WHERE user_id = ?1 ORDER BY used_at DESC LIMIT ?2)`,
		userID, models.MaxRecentStickers); err != nil {
		return fmt.Errorf("trim used stickers: %w", err)
	}
	return nil
}

// stickerID is the column value of a message's sticker.
func stickerID(sticker *models.MessageSticker) *string {
	if sticker == nil {
		return nil
	}
	return &sticker.ID
}
