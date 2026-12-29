package repository

import (
	"context"
	"database/sql"
	"encoding/json"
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

// libraryRevision is 0 for a user who never had a pack.
func libraryRevision(ctx context.Context, tx *sql.Tx, userID string) (int64, error) {
	var revision int64
	err := tx.QueryRowContext(ctx, `SELECT coalesce((SELECT revision FROM sticker_libraries WHERE user_id = ?), 0)`, userID).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("read the sticker library's revision: %w", err)
	}
	return revision, nil
}

func (r *sqliteStickerRepo) Change(ctx context.Context, userID string, write func(repo StickerRepository) error) (from, to int64, err error) {
	err = database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		if from, err = libraryRevision(ctx, tx, userID); err != nil {
			return err
		}
		if err := write(&sqliteStickerRepo{db: tx, defaultQuota: r.defaultQuota}); err != nil {
			return err
		}
		to, err = libraryRevision(ctx, tx, userID)
		return err
	})
	return from, to, err
}

func (r *sqliteStickerRepo) List(ctx context.Context, userID string, since int64) (*models.StickerLibrary, error) {
	library := &models.StickerLibrary{Limits: models.CurrentStickerLimits()}
	err := database.InReadTx(ctx, r.db, func(tx *sql.Tx) error {
		var err error
		if library.Revision, err = libraryRevision(ctx, tx, userID); err != nil {
			return err
		}
		var forgotten int64
		if err := tx.QueryRowContext(ctx, `SELECT coalesce((SELECT forgotten FROM sticker_libraries WHERE user_id = ?), 0)`, userID).Scan(&forgotten); err != nil {
			return fmt.Errorf("read what the sticker library forgot: %w", err)
		}
		// Ahead of this database: it was put back to an older copy, and nothing the asker has can be trusted.
		if since <= 0 || since < forgotten || since > library.Revision {
			since, library.Full = 0, true
		}
		if library.Stickers, err = savedStickers(ctx, tx, userID, since); err != nil {
			return err
		}
		library.Gone = []string{}
		if !library.Full {
			library.Gone, err = stringColumn(ctx, tx, `SELECT sticker_id FROM sticker_unsaved WHERE user_id = ? AND revision > ? ORDER BY revision`, userID, since)
			if err != nil {
				return err
			}
		}
		library.PackOrder, err = stringColumn(ctx, tx, `SELECT id FROM sticker_packs WHERE user_id = ? ORDER BY position, id`, userID)
		if err != nil {
			return err
		}
		if library.Packs, err = stickerPacks(ctx, tx, userID, since); err != nil {
			return err
		}
		library.Recent, err = stringColumn(ctx, tx, `
			SELECT r.sticker_id FROM sticker_recents r
			WHERE r.user_id = ?1
			  AND EXISTS (SELECT 1 FROM sticker_saved s WHERE s.user_id = ?1 AND s.sticker_id = r.sticker_id)
			ORDER BY r.used_at DESC, r.sticker_id`, userID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return library, nil
}

func savedStickers(ctx context.Context, tx *sql.Tx, userID string, since int64) ([]models.Sticker, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT f.id, f.file_url, f.width, f.height, f.animated, f.sha256
		FROM sticker_saved s JOIN sticker_files f ON f.id = s.sticker_id
		WHERE s.user_id = ? AND s.revision > ?
		ORDER BY s.revision DESC`, userID, since)
	if err != nil {
		return nil, fmt.Errorf("list saved stickers: %w", err)
	}
	defer rows.Close()
	out := []models.Sticker{}
	for rows.Next() {
		var s models.Sticker
		if err := rows.Scan(&s.ID, &s.FileURL, &s.Width, &s.Height, &s.Animated, &s.SHA256); err != nil {
			return nil, fmt.Errorf("scan saved sticker: %w", err)
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate saved stickers: %w", err)
	}
	return out, nil
}

func stickerPacks(ctx context.Context, tx *sql.Tx, userID string, since int64) ([]models.StickerPack, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT p.id, p.name, i.sticker_id
		FROM sticker_packs p LEFT JOIN sticker_pack_items i ON i.pack_id = p.id
		WHERE p.user_id = ? AND p.revision > ?
		ORDER BY p.position, p.id, i.position, i.sticker_id`, userID, since)
	if err != nil {
		return nil, fmt.Errorf("list sticker packs: %w", err)
	}
	defer rows.Close()
	out := []models.StickerPack{}
	for rows.Next() {
		pack := models.StickerPack{StickerIDs: []string{}}
		var id sql.NullString
		if err := rows.Scan(&pack.ID, &pack.Name, &id); err != nil {
			return nil, fmt.Errorf("scan sticker pack: %w", err)
		}
		if n := len(out); n == 0 || out[n-1].ID != pack.ID {
			out = append(out, pack)
		}
		if id.Valid {
			last := &out[len(out)-1]
			last.StickerIDs = append(last.StickerIDs, id.String)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate sticker packs: %w", err)
	}
	return out, nil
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
	pack := &models.StickerPack{Name: name, StickerIDs: []string{}}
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
		// Materialized, or the list is read again for every sticker of the pack.
		return withIDs(ctx, tx, `
			WITH asked (id, place) AS MATERIALIZED (SELECT value, key + 1 FROM json_each(?1))
			UPDATE sticker_pack_items SET position = asked.place
			FROM asked WHERE pack_id = ?2 AND sticker_id = asked.id`, stickerIDs, packID)
	})
}

// withIDs runs a write with a list of ids as its first argument, for json_each: one statement for however many there are.
func withIDs(ctx context.Context, tx *sql.Tx, query string, ids []string, args ...any) error {
	list, err := json.Marshal(ids)
	if err != nil {
		return fmt.Errorf("list sticker ids: %w", err)
	}
	if _, err := tx.ExecContext(ctx, query, append([]any{string(list)}, args...)...); err != nil {
		return fmt.Errorf("change stickers: %w", err)
	}
	return nil
}

func (r *sqliteStickerRepo) AddToPack(ctx context.Context, userID, packID string, stickerIDs []string) error {
	return database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		if err := (&sqliteStickerRepo{db: tx}).OwnsPack(ctx, userID, packID); err != nil {
			return err
		}
		// CROSS JOIN keeps the list outside: looked through once per saved sticker it takes over a second.
		return withIDs(ctx, tx, `
			INSERT INTO sticker_pack_items (pack_id, sticker_id, user_id, position)
			SELECT ?2, s.sticker_id, s.user_id, j.key + 1 + (SELECT coalesce(max(position), 0) FROM sticker_pack_items WHERE pack_id = ?2)
			FROM json_each(?1) j CROSS JOIN sticker_saved s ON s.user_id = ?3 AND s.sticker_id = j.value
			WHERE true
			ON CONFLICT(pack_id, sticker_id) DO NOTHING`, stickerIDs, packID, userID)
	})
}

func (r *sqliteStickerRepo) TakeFromPack(ctx context.Context, userID, packID string, stickerIDs []string) error {
	return database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		if err := (&sqliteStickerRepo{db: tx}).OwnsPack(ctx, userID, packID); err != nil {
			return err
		}
		return withIDs(ctx, tx, `DELETE FROM sticker_pack_items WHERE pack_id = ?2 AND sticker_id IN (SELECT value FROM json_each(?1))`, stickerIDs, packID)
	})
}

// Unsave leaves the packs to the cascade, and the charge to the trigger.
func (r *sqliteStickerRepo) Unsave(ctx context.Context, userID string, stickerIDs []string) error {
	return database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		return withIDs(ctx, tx, `DELETE FROM sticker_saved WHERE user_id = ?2 AND sticker_id IN (SELECT value FROM json_each(?1))`, stickerIDs, userID)
	})
}

// sameSet reports whether two lists hold the same distinct ids; a repeated one never matches.
func sameSet(held, asked []string) bool {
	a, b := slices.Sorted(slices.Values(held)), slices.Sorted(slices.Values(asked))
	return slices.Equal(a, b)
}

const stickerFileSelect = `SELECT id, file_url, width, height, animated, sha256, file_size, removed_at IS NOT NULL FROM sticker_files `

// storedSticker reads one picture row with what keeping it costs. ErrNotFound when there is none; one taken down is
// refused with its own code.
func storedSticker(ctx context.Context, tx *sql.Tx, where, value string) (*models.Sticker, int64, error) {
	var s models.Sticker
	var size int64
	var removed bool
	err := tx.QueryRowContext(ctx, stickerFileSelect+where, value).
		Scan(&s.ID, &s.FileURL, &s.Width, &s.Height, &s.Animated, &s.SHA256, &size, &removed)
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

// placeFunc puts a stored picture where its user asked for it and charges for it.
type placeFunc func(ctx context.Context, tx *sql.Tx, stickerID string, size int64) error

// saved keeps it, and puts it into a pack as well unless packID is empty.
func (r *sqliteStickerRepo) saved(userID, packID string) placeFunc {
	return func(ctx context.Context, tx *sql.Tx, stickerID string, size int64) error {
		if err := r.save(ctx, tx, userID, stickerID, size); err != nil || packID == "" {
			return err
		}
		return (&sqliteStickerRepo{db: tx}).AddToPack(ctx, userID, packID, []string{stickerID})
	}
}

func (r *sqliteStickerRepo) toSend(userID string) placeFunc {
	return func(ctx context.Context, tx *sql.Tx, stickerID string, size int64) error {
		return r.addOutgoing(ctx, tx, userID, stickerID, size)
	}
}

func (r *sqliteStickerRepo) KeepByHash(ctx context.Context, userID, packID, sha256 string) (*models.Sticker, error) {
	return r.place(ctx, `WHERE sha256 = ?`, sha256, r.saved(userID, packID))
}

func (r *sqliteStickerRepo) Keep(ctx context.Context, userID, stickerID string) (*models.Sticker, error) {
	return r.place(ctx, `WHERE id = ?`, stickerID, r.saved(userID, ""))
}

func (r *sqliteStickerRepo) SendByHash(ctx context.Context, userID, sha256 string) (*models.Sticker, error) {
	return r.place(ctx, `WHERE sha256 = ?`, sha256, r.toSend(userID))
}

func (r *sqliteStickerRepo) KeepNew(ctx context.Context, userID, packID string, file *models.StickerFile) (*models.Sticker, bool, error) {
	return r.placeNew(ctx, userID, file, r.saved(userID, packID))
}

func (r *sqliteStickerRepo) SendNew(ctx context.Context, userID string, file *models.StickerFile) (*models.Sticker, bool, error) {
	return r.placeNew(ctx, userID, file, r.toSend(userID))
}

func (r *sqliteStickerRepo) place(ctx context.Context, where, value string, put placeFunc) (*models.Sticker, error) {
	var sticker *models.Sticker
	err := database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		found, size, err := storedSticker(ctx, tx, where, value)
		if err != nil {
			return err
		}
		sticker = found
		return put(ctx, tx, sticker.ID, size)
	})
	if err != nil {
		return nil, err
	}
	return sticker, nil
}

func (r *sqliteStickerRepo) placeNew(ctx context.Context, userID string, file *models.StickerFile, put placeFunc) (*models.Sticker, bool, error) {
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
		return put(ctx, tx, sticker.ID, size)
	})
	if err != nil {
		return nil, false, err
	}
	return sticker, sticker.ID == file.ID, nil
}

// save keeps a sticker and charges for it. SQLite has one writer, so what is counted here is still true at the insert.
func (r *sqliteStickerRepo) save(ctx context.Context, tx *sql.Tx, userID, stickerID string, size int64) error {
	var kept bool
	var total int
	err := tx.QueryRowContext(ctx, `SELECT coalesce(max(sticker_id = ?2), 0), count(*) FROM sticker_saved WHERE user_id = ?1`, userID, stickerID).
		Scan(&kept, &total)
	if err != nil {
		return fmt.Errorf("count stickers: %w", err)
	}
	if kept {
		return nil
	}
	if total >= models.MaxStickersPerUser {
		return pkg.WithCode(fmt.Errorf("%w: at most %d stickers", pkg.ErrBadRequest, models.MaxStickersPerUser), pkg.CodeStickerLimit)
	}
	if err := r.charge(ctx, tx, userID, size); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO sticker_saved (user_id, sticker_id, size) VALUES (?, ?, ?)`, userID, stickerID, size); err != nil {
		return fmt.Errorf("save sticker: %w", err)
	}
	return nil
}

func (r *sqliteStickerRepo) charge(ctx context.Context, tx *sql.Tx, userID string, size int64) error {
	charged, err := NewSQLiteStorageRepo(tx).TryIncrement(ctx, userID, size, r.defaultQuota)
	if err != nil {
		return err
	}
	if !charged {
		return pkg.ErrQuotaExceeded
	}
	return nil
}

// addOutgoing makes room by dropping the user's oldest first, so that what a keyboard sends never fills the quota. A
// sticker handed over again counts as new, uncharged.
func (r *sqliteStickerRepo) addOutgoing(ctx context.Context, tx *sql.Tx, userID, stickerID string, size int64) error {
	now := time.Now().UnixMilli()
	err := changeOne(ctx, tx, pkg.ErrNotFound, `UPDATE sticker_outgoing SET added_at = ? WHERE user_id = ? AND sticker_id = ?`, now, userID, stickerID)
	if !errors.Is(err, pkg.ErrNotFound) {
		return err
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM sticker_outgoing WHERE user_id = ?1 AND sticker_id NOT IN (
			SELECT sticker_id FROM sticker_outgoing WHERE user_id = ?1 ORDER BY added_at DESC, sticker_id LIMIT ?2)`,
		userID, models.MaxOutgoingStickers-1); err != nil {
		return fmt.Errorf("trim outgoing stickers: %w", err)
	}
	if err := r.charge(ctx, tx, userID, size); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO sticker_outgoing (user_id, sticker_id, size, added_at) VALUES (?, ?, ?, ?)`,
		userID, stickerID, size, now); err != nil {
		return fmt.Errorf("take a sticker to send: %w", err)
	}
	return nil
}

func (r *sqliteStickerRepo) ExpireOutgoing(ctx context.Context, before time.Time) error {
	if _, err := r.db.ExecContext(ctx, `DELETE FROM sticker_outgoing WHERE added_at < ?`, before.UnixMilli()); err != nil {
		return fmt.Errorf("expire outgoing stickers: %w", err)
	}
	return nil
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

// DeleteUnused keeps the rows an admin took down, whose hash is the block, and what an open report shows.
func (r *sqliteStickerRepo) DeleteUnused(ctx context.Context, storedBefore time.Time) (int64, error) {
	result, err := r.db.ExecContext(ctx, `
		DELETE FROM sticker_files AS f
		WHERE f.removed_at IS NULL AND f.created_at < ?
		  AND NOT EXISTS (SELECT 1 FROM sticker_saved s WHERE s.sticker_id = f.id)
		  AND NOT EXISTS (SELECT 1 FROM sticker_outgoing o WHERE o.sticker_id = f.id)
		  AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.sticker_id = f.id)
		  AND NOT EXISTS (SELECT 1 FROM dm_messages d WHERE d.sticker_id = f.id)
		  AND NOT EXISTS (SELECT 1 FROM group_dm_messages g WHERE g.sticker_id = f.id)
		  AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.sticker_id = f.id AND r.status IN ('pending', 'reviewed'))`,
		storedBefore.UTC().Format("2006-01-02 15:04:05"))
	if err != nil {
		return 0, fmt.Errorf("delete unused stickers: %w", err)
	}
	return result.RowsAffected()
}
