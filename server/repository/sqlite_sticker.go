package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

type sqliteStickerRepo struct {
	db           database.TxQuerier
	defaultQuota int64
}

// NewSQLiteStickerRepo takes the quota a user without a storage row starts with.
func NewSQLiteStickerRepo(db database.TxQuerier, defaultQuota int64) *sqliteStickerRepo {
	return &sqliteStickerRepo{db: db, defaultQuota: defaultQuota}
}

var (
	_ StickerRepository    = (*sqliteStickerRepo)(nil)
	_ UnusedStickerSweeper = (*sqliteStickerRepo)(nil)
)

func (r *sqliteStickerRepo) List(ctx context.Context, userID string) (*models.StickerLibrary, error) {
	library := &models.StickerLibrary{Packs: []models.StickerPack{}, Recent: []string{}, Limits: models.CurrentStickerLimits()}
	err := database.InReadTx(ctx, r.db, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT p.id, p.name, f.id, f.file_url, f.width, f.height, f.animated
			FROM sticker_packs p
			LEFT JOIN sticker_pack_items i ON i.pack_id = p.id
			LEFT JOIN sticker_files f ON f.id = i.sticker_id
			WHERE p.user_id = ?
			ORDER BY p.position, p.id, i.position, i.sticker_id`, userID)
		if err != nil {
			return fmt.Errorf("list sticker packs: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var pack models.StickerPack
			var id, url sql.NullString
			var width, height sql.NullInt64
			var animated sql.NullBool
			if err := rows.Scan(&pack.ID, &pack.Name, &id, &url, &width, &height, &animated); err != nil {
				return fmt.Errorf("scan sticker pack: %w", err)
			}
			if n := len(library.Packs); n == 0 || library.Packs[n-1].ID != pack.ID {
				pack.Stickers = []models.Sticker{}
				library.Packs = append(library.Packs, pack)
			}
			if id.Valid {
				last := &library.Packs[len(library.Packs)-1]
				last.Stickers = append(last.Stickers, models.Sticker{
					ID: id.String, FileURL: url.String, Width: int(width.Int64), Height: int(height.Int64), Animated: animated.Bool,
				})
			}
		}
		if err := rows.Err(); err != nil {
			return fmt.Errorf("iterate sticker packs: %w", err)
		}
		library.Recent, err = stringColumn(ctx, tx, `
			SELECT r.sticker_id FROM sticker_recents r
			WHERE r.user_id = ?1
			  AND EXISTS (SELECT 1 FROM sticker_pack_items i WHERE i.user_id = ?1 AND i.sticker_id = r.sticker_id)
			ORDER BY r.used_at DESC, r.sticker_id`, userID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return library, nil
}

func stringColumn(ctx context.Context, db database.TxQuerier, query string, args ...any) ([]string, error) {
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("query ids: %w", err)
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			return nil, fmt.Errorf("scan id: %w", err)
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func (r *sqliteStickerRepo) CreatePack(ctx context.Context, userID, name string) (*models.StickerPack, error) {
	pack := &models.StickerPack{Name: name, Stickers: []models.Sticker{}}
	err := database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `
			INSERT INTO sticker_packs (id, user_id, name, position)
			SELECT lower(hex(randomblob(16))), ?1, ?2, coalesce(max(position), 0) + 1
			FROM sticker_packs WHERE user_id = ?1
			HAVING count(*) < ?3
			RETURNING id`, userID, name, models.MaxStickerPacks).Scan(&pack.ID)
		if errors.Is(err, sql.ErrNoRows) {
			return pkg.WithCode(fmt.Errorf("%w: at most %d sticker packs", pkg.ErrBadRequest, models.MaxStickerPacks), pkg.CodeStickerPackLimit)
		}
		if err != nil {
			return fmt.Errorf("create sticker pack: %w", err)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return pack, nil
}

func packNotFound() error    { return fmt.Errorf("%w: sticker pack not found", pkg.ErrNotFound) }
func stickerNotFound() error { return fmt.Errorf("%w: sticker not found", pkg.ErrNotFound) }

// changeOne runs a write that must hit exactly the row it names, or answers missing.
func changeOne(ctx context.Context, db database.TxQuerier, missing error, query string, args ...any) error {
	result, err := db.ExecContext(ctx, query, args...)
	if err != nil {
		return fmt.Errorf("change stickers: %w", err)
	}
	n, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("change stickers: %w", err)
	}
	if n == 0 {
		return missing
	}
	return nil
}

func (r *sqliteStickerRepo) RenamePack(ctx context.Context, userID, packID, name string) error {
	return changeOne(ctx, r.db, packNotFound(), `UPDATE sticker_packs SET name = ? WHERE id = ? AND user_id = ?`, name, packID, userID)
}

// DeletePack takes its stickers with it by cascade; the trigger on them gives the quota back.
func (r *sqliteStickerRepo) DeletePack(ctx context.Context, userID, packID string) error {
	return changeOne(ctx, r.db, packNotFound(), `DELETE FROM sticker_packs WHERE id = ? AND user_id = ?`, packID, userID)
}

func (r *sqliteStickerRepo) OwnsPack(ctx context.Context, userID, packID string) error {
	var owned bool
	err := r.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sticker_packs WHERE id = ? AND user_id = ?)`, packID, userID).Scan(&owned)
	if err != nil {
		return fmt.Errorf("look up sticker pack: %w", err)
	}
	if !owned {
		return packNotFound()
	}
	return nil
}

func (r *sqliteStickerRepo) OrderPacks(ctx context.Context, userID string, packIDs []string) error {
	return database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		held, err := stringColumn(ctx, tx, `SELECT id FROM sticker_packs WHERE user_id = ?`, userID)
		if err != nil {
			return err
		}
		if !sameSet(held, packIDs) {
			return fmt.Errorf("%w: the sticker packs have changed", pkg.ErrConflict)
		}
		for i, id := range packIDs {
			if err := changeOne(ctx, tx, packNotFound(), `UPDATE sticker_packs SET position = ? WHERE id = ? AND user_id = ?`, i+1, id, userID); err != nil {
				return err
			}
		}
		return nil
	})
}

func (r *sqliteStickerRepo) OrderStickers(ctx context.Context, userID, packID string, stickerIDs []string) error {
	return database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		if err := (&sqliteStickerRepo{db: tx}).OwnsPack(ctx, userID, packID); err != nil {
			return err
		}
		held, err := stringColumn(ctx, tx, `SELECT sticker_id FROM sticker_pack_items WHERE pack_id = ?`, packID)
		if err != nil {
			return err
		}
		if !sameSet(held, stickerIDs) {
			return fmt.Errorf("%w: the sticker pack has changed", pkg.ErrConflict)
		}
		for i, id := range stickerIDs {
			if err := changeOne(ctx, tx, stickerNotFound(), `UPDATE sticker_pack_items SET position = ? WHERE pack_id = ? AND sticker_id = ?`, i+1, packID, id); err != nil {
				return err
			}
		}
		return nil
	})
}

// sameSet reports whether two lists hold the same distinct ids; a repeated one never matches.
func sameSet(held, asked []string) bool {
	a, b := slices.Sorted(slices.Values(held)), slices.Sorted(slices.Values(asked))
	return slices.Equal(a, b)
}

const stickerFileSelect = `SELECT id, file_url, width, height, animated, file_size, removed_at IS NOT NULL FROM sticker_files `

// storedSticker reads one picture row with what keeping it costs. ErrNotFound when there is none; one taken down is
// refused with its own code.
func storedSticker(ctx context.Context, tx *sql.Tx, where, value string) (*models.Sticker, int64, error) {
	var s models.Sticker
	var size int64
	var removed bool
	err := tx.QueryRowContext(ctx, stickerFileSelect+where, value).
		Scan(&s.ID, &s.FileURL, &s.Width, &s.Height, &s.Animated, &size, &removed)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, 0, stickerNotFound()
	}
	if err != nil {
		return nil, 0, fmt.Errorf("read sticker: %w", err)
	}
	if removed {
		return nil, 0, pkg.WithCode(fmt.Errorf("%w: this sticker was removed by an administrator", pkg.ErrForbidden), pkg.CodeStickerRemoved)
	}
	return &s, size, nil
}

func (r *sqliteStickerRepo) KeepByHash(ctx context.Context, userID, packID, sha256 string) (*models.Sticker, error) {
	return r.keep(ctx, userID, packID, `WHERE sha256 = ?`, sha256)
}

func (r *sqliteStickerRepo) Keep(ctx context.Context, userID, packID, stickerID string) (*models.Sticker, error) {
	return r.keep(ctx, userID, packID, `WHERE id = ?`, stickerID)
}

func (r *sqliteStickerRepo) keep(ctx context.Context, userID, packID, where, value string) (*models.Sticker, error) {
	var sticker *models.Sticker
	err := database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		found, size, err := storedSticker(ctx, tx, where, value)
		if err != nil {
			return err
		}
		sticker = found
		return r.addToPack(ctx, tx, userID, packID, sticker.ID, size)
	})
	if err != nil {
		return nil, err
	}
	return sticker, nil
}

func (r *sqliteStickerRepo) KeepNew(ctx context.Context, userID, packID string, file *models.StickerFile) (*models.Sticker, bool, error) {
	var sticker *models.Sticker
	err := database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO sticker_files (id, sha256, file_url, file_size, mime_type, width, height, animated, uploaded_by)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(sha256) DO NOTHING`,
			file.ID, file.SHA256, file.FileURL, file.FileSize, file.MimeType, file.Width, file.Height, file.Animated, userID)
		if err != nil {
			return fmt.Errorf("store sticker: %w", err)
		}
		found, size, err := storedSticker(ctx, tx, `WHERE sha256 = ?`, file.SHA256)
		if err != nil {
			return err
		}
		sticker = found
		return r.addToPack(ctx, tx, userID, packID, sticker.ID, size)
	})
	if err != nil {
		return nil, false, err
	}
	return sticker, sticker.ID == file.ID, nil
}

// addToPack puts a sticker at the end of the user's pack and charges for it. SQLite has one writer, so what is counted
// here is still true at the insert.
func (r *sqliteStickerRepo) addToPack(ctx context.Context, tx *sql.Tx, userID, packID, stickerID string, size int64) error {
	if err := (&sqliteStickerRepo{db: tx}).OwnsPack(ctx, userID, packID); err != nil {
		return err
	}
	var kept bool
	var inPack, total, last int
	err := tx.QueryRowContext(ctx, `
		SELECT coalesce(max(pack_id = ?2 AND sticker_id = ?3), 0), coalesce(sum(pack_id = ?2), 0), count(*),
		       coalesce(max(iif(pack_id = ?2, position, 0)), 0)
		FROM sticker_pack_items WHERE user_id = ?1`, userID, packID, stickerID).Scan(&kept, &inPack, &total, &last)
	if err != nil {
		return fmt.Errorf("count stickers: %w", err)
	}
	switch {
	case kept:
		return nil
	case inPack >= models.MaxStickersPerPack:
		return packFull()
	case total >= models.MaxStickersPerUser:
		return pkg.WithCode(fmt.Errorf("%w: at most %d stickers", pkg.ErrBadRequest, models.MaxStickersPerUser), pkg.CodeStickerLimit)
	}
	charged, err := NewSQLiteStorageRepo(tx).TryIncrement(ctx, userID, size, r.defaultQuota)
	if err != nil {
		return err
	}
	if !charged {
		return pkg.ErrQuotaExceeded
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO sticker_pack_items (pack_id, sticker_id, user_id, size, position) VALUES (?, ?, ?, ?, ?)`,
		packID, stickerID, userID, size, last+1)
	if err != nil {
		return fmt.Errorf("keep sticker: %w", err)
	}
	return nil
}

func packFull() error {
	return pkg.WithCode(fmt.Errorf("%w: at most %d stickers in a pack", pkg.ErrBadRequest, models.MaxStickersPerPack), pkg.CodeStickerPackFull)
}

func (r *sqliteStickerRepo) RemoveSticker(ctx context.Context, userID, packID, stickerID string) error {
	return changeOne(ctx, r.db, stickerNotFound(),
		`DELETE FROM sticker_pack_items WHERE pack_id = ? AND sticker_id = ? AND user_id = ?`, packID, stickerID, userID)
}

// MoveSticker puts it at the end of the other pack. One that is there already stays once, and the moved copy is given back.
func (r *sqliteStickerRepo) MoveSticker(ctx context.Context, userID, fromPackID, toPackID, stickerID string) error {
	return database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		own := &sqliteStickerRepo{db: tx}
		if err := own.OwnsPack(ctx, userID, toPackID); err != nil {
			return err
		}
		var held, there bool
		var count, last int
		err := tx.QueryRowContext(ctx, `
			SELECT EXISTS(SELECT 1 FROM sticker_pack_items WHERE pack_id = ?1 AND sticker_id = ?3 AND user_id = ?4),
			       coalesce(max(sticker_id = ?3), 0), count(*), coalesce(max(position), 0)
			FROM sticker_pack_items WHERE pack_id = ?2`, fromPackID, toPackID, stickerID, userID).Scan(&held, &there, &count, &last)
		if err != nil {
			return fmt.Errorf("read sticker to move: %w", err)
		}
		switch {
		case !held:
			return stickerNotFound()
		case fromPackID == toPackID:
			return nil
		case there:
			return own.RemoveSticker(ctx, userID, fromPackID, stickerID)
		case count >= models.MaxStickersPerPack:
			return packFull()
		}
		return changeOne(ctx, tx, stickerNotFound(),
			`UPDATE sticker_pack_items SET pack_id = ?, position = ? WHERE pack_id = ? AND sticker_id = ? AND user_id = ?`,
			toPackID, last+1, fromPackID, stickerID, userID)
	})
}

func (r *sqliteStickerRepo) ChannelMessageSticker(ctx context.Context, messageID string) (string, string, error) {
	var stickerID, channelID string
	err := r.db.QueryRowContext(ctx, `SELECT sticker_id, channel_id FROM messages WHERE id = ? AND sticker_id IS NOT NULL`, messageID).
		Scan(&stickerID, &channelID)
	return stickerID, channelID, sourceError(err)
}

func (r *sqliteStickerRepo) DMMessageSticker(ctx context.Context, userID, messageID string) (string, error) {
	var stickerID string
	err := r.db.QueryRowContext(ctx, `
		SELECT m.sticker_id FROM dm_messages m JOIN dm_channels c ON c.id = m.dm_channel_id
		WHERE m.id = ? AND m.sticker_id IS NOT NULL AND ? IN (c.user1_id, c.user2_id)`, messageID, userID).Scan(&stickerID)
	return stickerID, sourceError(err)
}

func (r *sqliteStickerRepo) GroupMessageSticker(ctx context.Context, userID, messageID string) (string, error) {
	var stickerID string
	err := r.db.QueryRowContext(ctx, `
		SELECT m.sticker_id FROM group_dm_messages m JOIN group_dm_members me ON me.group_id = m.group_id
		WHERE m.id = ? AND m.sticker_id IS NOT NULL AND m.deleted = 0 AND me.user_id = ?`, messageID, userID).Scan(&stickerID)
	return stickerID, sourceError(err)
}

func sourceError(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return stickerNotFound()
	}
	if err != nil {
		return fmt.Errorf("read a message's sticker: %w", err)
	}
	return nil
}

// DeleteUnused keeps the rows an admin took down: their hash is the block.
func (r *sqliteStickerRepo) DeleteUnused(ctx context.Context, storedBefore time.Time) (int64, error) {
	result, err := r.db.ExecContext(ctx, `
		DELETE FROM sticker_files AS f
		WHERE f.removed_at IS NULL AND f.created_at < ?
		  AND NOT EXISTS (SELECT 1 FROM sticker_pack_items i WHERE i.sticker_id = f.id)
		  AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.sticker_id = f.id)
		  AND NOT EXISTS (SELECT 1 FROM dm_messages d WHERE d.sticker_id = f.id)
		  AND NOT EXISTS (SELECT 1 FROM group_dm_messages g WHERE g.sticker_id = f.id)`,
		storedBefore.UTC().Format("2006-01-02 15:04:05"))
	if err != nil {
		return 0, fmt.Errorf("delete unused stickers: %w", err)
	}
	return result.RowsAffected()
}
