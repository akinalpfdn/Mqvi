package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

type sqliteVoiceMessageRepo struct {
	db   database.TxQuerier
	pool *sql.DB
}

func NewSQLiteVoiceMessageRepo(db *sql.DB) VoiceMessageRepository {
	return &sqliteVoiceMessageRepo{db: db, pool: db}
}

// Publish only after the row, its author and all attachment records are available.
func (r *sqliteVoiceMessageRepo) CreateComplete(ctx context.Context, msg *models.VoiceMessage) (*models.VoiceMessage, error) {
	var full *models.VoiceMessage
	err := database.WithTx(ctx, r.pool, func(tx *sql.Tx) error {
		q := sqliteVoiceMessageRepo{db: tx}
		if err := q.create(ctx, msg); err != nil {
			return err
		}
		for i := range msg.Attachments {
			a := &msg.Attachments[i]
			a.VoiceMessageID = msg.ID
			if err := q.createAttachment(ctx, a); err != nil {
				return err
			}
		}
		var err error
		full, err = q.GetByID(ctx, msg.ID)
		return err
	})
	if err != nil {
		return nil, err
	}
	full.Attachments = msg.Attachments
	return full, nil
}

// At startup no room from the prior single-instance process can be joined.
// Keep each transaction scoped to one room. Files remain in the durable retry
// queue even if the process dies between recovery and the next cleanup sweep.
func (r *sqliteVoiceMessageRepo) RecoverBefore(ctx context.Context, cutoff int64) error {
	rows, err := r.db.QueryContext(ctx, "SELECT DISTINCT channel_id FROM voice_messages WHERE session_start < ?", cutoff)
	if err != nil {
		return fmt.Errorf("find expired voice rooms: %w", err)
	}
	defer rows.Close()
	var rooms []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		rooms = append(rooms, id)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	var failures []error
	for _, id := range rooms {
		if err := ctx.Err(); err != nil {
			return err
		}
		if _, err := r.RemoveWithFiles(ctx, id, cutoff-1, ""); err != nil {
			failures = append(failures, fmt.Errorf("recover voice room %s: %w", id, err))
		}
	}
	return errors.Join(failures...)
}

// Commit the retry record before a cascade can take the last reference to a file.
// The normal path removes it immediately after unlink. The cleanup worker recovers
// from process exit or a failed unlink using the same idempotent URL.
func (r *sqliteVoiceMessageRepo) QueueFile(ctx context.Context, url string) error {
	return NewSQLiteCleanupRepo(r.db).EnqueueFailedFile(ctx, url, "voice attachment removal", time.Now().UTC().Add(time.Minute))
}

func (r *sqliteVoiceMessageRepo) FileRemoved(ctx context.Context, url string) error {
	_, err := r.db.ExecContext(ctx, "DELETE FROM cleanup_failed_files WHERE file_url = ?", url)
	return err
}

func (r *sqliteVoiceMessageRepo) RemoveWithFiles(ctx context.Context, channelID string, session int64, messageID string) ([]string, error) {
	var urls []string
	err := database.WithTx(ctx, r.pool, func(tx *sql.Tx) error {
		q := sqliteVoiceMessageRepo{db: tx}
		var err error
		if messageID == "" {
			urls, err = q.attachmentURLs(ctx, channelID, session)
		} else {
			var byID map[string][]models.VoiceMessageAttachment
			byID, err = q.GetAttachmentsByMessageIDs(ctx, []string{messageID})
			for _, a := range byID[messageID] {
				urls = append(urls, a.FileURL)
			}
		}
		if err != nil {
			return err
		}
		for _, url := range urls {
			if err := q.QueueFile(ctx, url); err != nil {
				return err
			}
		}
		if messageID != "" {
			return q.deleteMessage(ctx, messageID)
		}
		return q.deleteByChannel(ctx, channelID, session)
	})
	if err != nil {
		return nil, err
	}
	return urls, nil
}

func (r *sqliteVoiceMessageRepo) create(ctx context.Context, m *models.VoiceMessage) error {
	query := `
		INSERT INTO voice_messages (id, channel_id, user_id, content, reply_to_id, session_start)
		VALUES (lower(hex(randomblob(8))), ?, ?, ?, ?, ?)
		RETURNING id, created_at`
	err := r.db.QueryRowContext(ctx, query, m.ChannelID, m.UserID, m.Content, m.ReplyToID, m.SessionStart).
		Scan(&m.ID, &m.CreatedAt)
	if err != nil {
		return fmt.Errorf("create voice message: %w", err)
	}
	return nil
}

const voiceMessageSelect = `
    SELECT vm.session_start, vm.rowid, vm.id, vm.channel_id, vm.user_id, vm.content, vm.edited_at, vm.created_at, vm.reply_to_id,
           u.id, u.username, u.display_name, u.avatar_url, u.status, u.deleted_at, u.is_hard_deleted,
           parent.id, parent.content, pu.id, COALESCE(pu.username,''), pu.display_name, pu.avatar_url, pu.deleted_at
    FROM voice_messages vm
    LEFT JOIN users u ON vm.user_id = u.id
    LEFT JOIN voice_messages parent ON parent.id = vm.reply_to_id AND parent.channel_id = vm.channel_id AND parent.session_start = vm.session_start
    LEFT JOIN users pu ON parent.user_id = pu.id `

func scanVoiceMessage(row interface{ Scan(...any) error }) (*models.VoiceMessage, error) {
	var m models.VoiceMessage
	var author, original models.User
	var uid, parentID, parentUID sql.NullString
	var content *string
	err := row.Scan(&m.SessionStart, &m.Sequence, &m.ID, &m.ChannelID, &m.UserID, &m.Content, &m.EditedAt, &m.CreatedAt, &m.ReplyToID,
		&uid, &author.Username, &author.DisplayName, &author.AvatarURL, &author.Status, &author.DeletedAt, &author.IsHardDeleted,
		&parentID, &content, &parentUID, &original.Username, &original.DisplayName, &original.AvatarURL, &original.DeletedAt)
	if err != nil {
		return nil, err
	}
	if uid.Valid {
		author.ID = uid.String
		m.Author = &author
	}
	if parentID.Valid {
		m.ReferencedMessage = &models.MessageReference{ID: parentID.String, Content: content}
		if parentUID.Valid {
			original.ID = parentUID.String
			m.ReferencedMessage.Author = &original
		}
	}
	return &m, nil
}

func (r *sqliteVoiceMessageRepo) GetByID(ctx context.Context, id string) (*models.VoiceMessage, error) {
	msg, err := scanVoiceMessage(r.db.QueryRowContext(ctx, voiceMessageSelect+"WHERE vm.id = ?", id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, pkg.ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("get voice message by id: %w", err)
	}
	return msg, nil
}

func (r *sqliteVoiceMessageRepo) GetByChannelID(ctx context.Context, channelID string, session, before int64, limit int) ([]models.VoiceMessage, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	// SQLite timestamps tie within a second. Insertion order also keeps a deleted cursor usable.
	query := voiceMessageSelect + "WHERE vm.channel_id = ? AND vm.session_start = ?"
	args := []any{channelID, session}
	if before > 0 {
		query += " AND vm.rowid < ?"
		args = append(args, before)
	}
	rows, err := r.db.QueryContext(ctx, query+" ORDER BY vm.rowid DESC LIMIT ?", append(args, limit)...)
	if err != nil {
		return nil, fmt.Errorf("list voice messages: %w", err)
	}
	defer rows.Close()
	out := make([]models.VoiceMessage, 0, limit)
	for rows.Next() {
		msg, err := scanVoiceMessage(rows)
		if err != nil {
			return nil, fmt.Errorf("scan voice message: %w", err)
		}
		out = append(out, *msg)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate voice messages: %w", err)
	}
	slices.Reverse(out)
	return out, nil
}

func (r *sqliteVoiceMessageRepo) UpdateContent(ctx context.Context, id, content string) error {
	res, err := r.db.ExecContext(ctx,
		`UPDATE voice_messages SET content = ?, edited_at = CURRENT_TIMESTAMP WHERE id = ?`,
		content, id,
	)
	if err != nil {
		return fmt.Errorf("update voice message: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("update voice message rows: %w", err)
	}
	if n == 0 {
		return pkg.ErrNotFound
	}
	return nil
}

func (r *sqliteVoiceMessageRepo) deleteMessage(ctx context.Context, id string) error {
	res, err := r.db.ExecContext(ctx, `DELETE FROM voice_messages WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("delete voice message: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("delete voice message rows: %w", err)
	}
	if n == 0 {
		return pkg.ErrNotFound
	}
	return nil
}

func (r *sqliteVoiceMessageRepo) attachmentURLs(ctx context.Context, channelID string, session int64) ([]string, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT a.file_url FROM voice_message_attachments a
        JOIN voice_messages m ON m.id = a.voice_message_id WHERE m.channel_id = ? AND m.session_start <= ?`, channelID, session)
	if err != nil {
		return nil, fmt.Errorf("list voice files: %w", err)
	}
	defer rows.Close()
	var urls []string
	for rows.Next() {
		var url string
		if err := rows.Scan(&url); err != nil {
			return nil, err
		}
		urls = append(urls, url)
	}
	return urls, rows.Err()
}

func (r *sqliteVoiceMessageRepo) deleteByChannel(ctx context.Context, channelID string, session int64) error {
	if _, err := r.db.ExecContext(ctx, "DELETE FROM voice_messages WHERE channel_id = ? AND session_start <= ?", channelID, session); err != nil {
		return fmt.Errorf("delete voice messages by channel: %w", err)
	}
	return nil
}

func (r *sqliteVoiceMessageRepo) SetReaction(ctx context.Context, messageID, userID, emoji string, active bool) error {
	query := `DELETE FROM voice_message_reactions WHERE voice_message_id=? AND user_id=? AND emoji=?`
	if active {
		query = `INSERT INTO voice_message_reactions (voice_message_id,user_id,emoji) VALUES(?,?,?) ON CONFLICT DO NOTHING`
	}
	if _, err := r.db.ExecContext(ctx, query, messageID, userID, emoji); err != nil {
		return fmt.Errorf("set voice reaction: %w", err)
	}
	return nil
}

func (r *sqliteVoiceMessageRepo) Reactions(ctx context.Context, ids []string) (map[string][]models.ReactionGroup, error) {
	out := make(map[string][]models.ReactionGroup)
	if len(ids) == 0 {
		return out, nil
	}
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	rows, err := r.db.QueryContext(ctx, `SELECT voice_message_id, emoji, COUNT(*), GROUP_CONCAT(user_id)
        FROM voice_message_reactions WHERE voice_message_id IN (?`+strings.Repeat(",?", len(ids)-1)+`)
        GROUP BY voice_message_id,emoji ORDER BY MIN(rowid)`, args...)
	if err != nil {
		return nil, fmt.Errorf("list voice reactions: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id, users string
		var g models.ReactionGroup
		if err := rows.Scan(&id, &g.Emoji, &g.Count, &users); err != nil {
			return nil, err
		}
		g.Users = strings.Split(users, ",")
		out[id] = append(out[id], g)
	}
	return out, rows.Err()
}

func (r *sqliteVoiceMessageRepo) createAttachment(ctx context.Context, a *models.VoiceMessageAttachment) error {
	err := r.db.QueryRowContext(ctx,
		`INSERT INTO voice_message_attachments (id, voice_message_id, file_name, file_url, file_size, mime_type)
		 VALUES (lower(hex(randomblob(8))), ?, ?, ?, ?, ?)
		 RETURNING id`,
		a.VoiceMessageID, a.Filename, a.FileURL, a.FileSize, a.MimeType,
	).Scan(&a.ID)
	if err != nil {
		return fmt.Errorf("create voice message attachment: %w", err)
	}
	return nil
}

func (r *sqliteVoiceMessageRepo) GetAttachmentsByMessageIDs(ctx context.Context, messageIDs []string) (map[string][]models.VoiceMessageAttachment, error) {
	if len(messageIDs) == 0 {
		return make(map[string][]models.VoiceMessageAttachment), nil
	}
	placeholders := strings.Repeat("?,", len(messageIDs))
	placeholders = placeholders[:len(placeholders)-1]

	query := fmt.Sprintf(`
		SELECT id, voice_message_id, file_name, file_url, file_size, mime_type
		FROM voice_message_attachments
		WHERE voice_message_id IN (%s)`, placeholders)

	args := make([]any, len(messageIDs))
	for i, id := range messageIDs {
		args[i] = id
	}

	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list voice message attachments: %w", err)
	}
	defer rows.Close()

	out := make(map[string][]models.VoiceMessageAttachment)
	for rows.Next() {
		var a models.VoiceMessageAttachment
		if err := rows.Scan(&a.ID, &a.VoiceMessageID, &a.Filename, &a.FileURL, &a.FileSize, &a.MimeType); err != nil {
			return nil, fmt.Errorf("scan voice message attachment: %w", err)
		}
		out[a.VoiceMessageID] = append(out[a.VoiceMessageID], a)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate voice message attachments: %w", err)
	}
	return out, nil
}
