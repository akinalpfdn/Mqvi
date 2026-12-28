package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

type sqliteMessageRepo struct {
	db database.TxQuerier
}

func NewSQLiteMessageRepo(db database.TxQuerier) MessageRepository {
	return &sqliteMessageRepo{db: db}
}

// Create stores the message with its files and mentions, raises the unread count of every reader of its channel and
// records the change, in one transaction: a reader sees all of it or none. It fills the ID (unless the caller chose it),
// the creation times and the change position. ErrDuplicateClientNonce when its author already used its nonce.
func (r *sqliteMessageRepo) Create(ctx context.Context, message *models.Message) error {
	return database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		if err := claimSticker(ctx, tx, message.UserID, message.Sticker); err != nil {
			return err
		}
		if err := insertMessage(ctx, tx, message); err != nil {
			return err
		}
		attachments := NewSQLiteAttachmentRepo(tx)
		for i := range message.Attachments {
			message.Attachments[i].MessageID = message.ID
			if err := attachments.Create(ctx, &message.Attachments[i]); err != nil {
				return err
			}
		}
		if err := saveMentions(ctx, tx, message); err != nil {
			return err
		}
		if err := NewSQLiteReadStateRepo(tx).IncrementUnreadCounts(ctx, message.ChannelID, message.UserID); err != nil {
			return err
		}
		var err error
		message.ChangePosition, err = channelChangeLog.record(ctx, tx, message.ID, changeCreate)
		return err
	})
}

func saveMentions(ctx context.Context, tx *sql.Tx, message *models.Message) error {
	if err := NewSQLiteMentionRepo(tx).SaveMentions(ctx, message.ID, message.Mentions); err != nil {
		return err
	}
	return NewSQLiteRoleMentionRepo(tx).SaveRoleMentions(ctx, message.ID, message.RoleMentions)
}

func insertMessage(ctx context.Context, tx *sql.Tx, message *models.Message) error {
	query := `
		INSERT INTO messages (id, channel_id, user_id, content, reply_to_id,
			encryption_version, ciphertext, sender_device_id, e2ee_metadata, client_nonce, sticker_id)
		VALUES (COALESCE(NULLIF(?, ''), lower(hex(randomblob(8)))), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		RETURNING id, created_at`

	err := tx.QueryRowContext(ctx, query,
		message.ID,
		message.ChannelID,
		message.UserID,
		message.Content,
		message.ReplyToID,
		message.EncryptionVersion,
		message.Ciphertext,
		message.SenderDeviceID,
		message.E2EEMetadata,
		message.ClientNonce,
		stickerID(message.Sticker),
	).Scan(&message.ID, &message.CreatedAt)

	if err != nil {
		if isClientNonceViolation(err) {
			return ErrDuplicateClientNonce
		}
		return fmt.Errorf("failed to create message: %w", err)
	}

	return nil
}

func (r *sqliteMessageRepo) GetByAuthorNonce(ctx context.Context, userID, nonce string) (string, string, error) {
	var id, channelID string
	err := r.db.QueryRowContext(ctx,
		`SELECT id, channel_id FROM messages WHERE user_id = ? AND client_nonce = ?`, userID, nonce,
	).Scan(&id, &channelID)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", pkg.ErrNotFound
	}
	if err != nil {
		return "", "", fmt.Errorf("failed to look up message by client nonce: %w", err)
	}
	return id, channelID, nil
}

// isClientNonceViolation tells a repeated client_nonce from any other constraint failure: only the
// author+nonce index names the client_nonce column.
func isClientNonceViolation(err error) bool {
	return isUniqueViolation(err) && strings.Contains(err.Error(), "client_nonce")
}

// InChannel reports whether the message exists in the channel.
func (r *sqliteMessageRepo) InChannel(ctx context.Context, messageID, channelID string) (bool, error) {
	var found bool
	err := r.db.QueryRowContext(ctx,
		`SELECT EXISTS(SELECT 1 FROM messages WHERE id = ? AND channel_id = ?)`, messageID, channelID).Scan(&found)
	if err != nil {
		return false, fmt.Errorf("check message %s in channel %s: %w", messageID, channelID, err)
	}
	return found, nil
}

// GetByID reads one message as a page reads it (the same projection: its author, its reply, its nonce); a deleted
// author's message stays readable.
func (r *sqliteMessageRepo) GetByID(ctx context.Context, id string) (*models.Message, error) {
	messages, err := r.queryPage(ctx, messagePageSelect+` WHERE m.id = ?`, id)
	if err != nil {
		return nil, fmt.Errorf("failed to get message by id: %w", err)
	}
	if len(messages) == 0 {
		return nil, pkg.ErrNotFound
	}
	return &messages[0], nil
}

// messagePageSelect is the projection and joins every page of a channel reads: the message, its author, and the message
// it replies to with that message's author.
const messagePageSelect = `
	SELECT m.id, m.channel_id, m.user_id, m.content, m.edited_at, m.created_at, m.reply_to_id,
	       m.encryption_version, m.ciphertext, m.sender_device_id, m.e2ee_metadata, m.client_nonce,
	       u.id, u.username, u.display_name, u.avatar_url, u.status, u.deleted_at, u.is_hard_deleted,
	       rm.id, rm.content, rm.sticker_id IS NOT NULL,
	       ru.id, ru.username, ru.display_name, ru.avatar_url, ru.deleted_at, ru.is_hard_deleted,
	       ` + messageStickerColumns + `
	FROM messages m
	` + messageStickerJoin + `
	LEFT JOIN users u ON m.user_id = u.id
	LEFT JOIN messages rm ON m.reply_to_id = rm.id
	LEFT JOIN users ru ON rm.user_id = ru.id`

// GetByChannelID returns messages with cursor-based pagination.
// Reply references are loaded via LEFT JOIN (max 1 per message, so JOIN is preferred over batch).
// Results are DESC-ordered (frontend reverses for display).
func (r *sqliteMessageRepo) GetByChannelID(ctx context.Context, channelID string, beforeID string, limit int) ([]models.Message, error) {
	if beforeID == "" {
		return r.queryPage(ctx, messagePageSelect+`
			WHERE m.channel_id = ?
			ORDER BY m.created_at DESC, m.rowid DESC
			LIMIT ?`, channelID, limit)
	}
	// Cursor pagination: messages strictly before the cursor in (created_at, rowid) order.
	// created_at is second-precision (CURRENT_TIMESTAMP), so comparing it alone skipped every
	// message written in the cursor's own second — they were neither on this page nor the next.
	// rowid breaks the tie in insertion order; dm_messages has done the same since 958a37b.
	return r.queryPage(ctx, messagePageSelect+`
		WHERE m.channel_id = ?
		  AND (m.created_at, m.rowid) <
		      (SELECT created_at, rowid FROM messages WHERE id = ? AND channel_id = ?)
		ORDER BY m.created_at DESC, m.rowid DESC
		LIMIT ?`, channelID, beforeID, channelID, limit)
}

func (r *sqliteMessageRepo) CreatePosition(ctx context.Context, channelID, messageID string) (models.ChangePosition, error) {
	return channelChangeLog.createPosition(ctx, r.db, channelID, messageID)
}

// ChangeLogHead is the channel change log's head: a page read after it holds every change up to it.
func (r *sqliteMessageRepo) ChangeLogHead(ctx context.Context) (int64, error) {
	return channelChangeLog.head(ctx, r.db)
}

// Changes returns what changed in a channel after a sequence, at most limit log rows: the changed messages as they are
// now, the ids deleted, the sequence reached, whether more follow, and whether the log still reaches back to `after`.
// With creates it also tells new messages, reactions and pins (changeLog.since).
func (r *sqliteMessageRepo) Changes(ctx context.Context, channelID string, after int64, limit int, creates bool) (*models.MessageChanges, error) {
	read, err := channelChangeLog.since(ctx, r.db, channelID, after, limit, creates)
	if err != nil {
		return nil, err
	}
	changes := &models.MessageChanges{
		Deleted: read.deleted, Seq: read.seq, HasMore: read.hasMore, Complete: read.complete,
	}
	if changes.Edited, err = r.byIDs(ctx, channelID, read.edited); err != nil {
		return nil, err
	}
	if creates {
		created, err := r.byIDs(ctx, channelID, read.created)
		if err != nil {
			return nil, err
		}
		changes.Created, changes.PinsChanged = &created, &read.pinsChanged
	}
	return changes, nil
}

// byIDs reads the channel's messages with these ids, oldest first; one deleted meanwhile is left out.
func (r *sqliteMessageRepo) byIDs(ctx context.Context, channelID string, ids []string) ([]models.Message, error) {
	if len(ids) == 0 {
		return []models.Message{}, nil
	}
	messages, err := r.queryPage(ctx, messagePageSelect+`
		WHERE m.channel_id = ? AND m.id IN (`+sqlPlaceholders(len(ids))+`)
		ORDER BY m.created_at, m.rowid`, append([]any{channelID}, idArgs(ids)...)...)
	if err != nil {
		return nil, err
	}
	if messages == nil {
		messages = []models.Message{}
	}
	return messages, nil
}

// queryPage runs a page query over messagePageSelect and scans its rows in the order the query gives.
func (r *sqliteMessageRepo) queryPage(ctx context.Context, query string, args ...any) ([]models.Message, error) {
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("failed to get messages by channel: %w", err)
	}
	defer rows.Close()

	var messages []models.Message
	for rows.Next() {
		var msg models.Message
		var author models.User
		var authorID sql.NullString

		var refMsgID, refMsgContent sql.NullString
		var refAuthorID, refAuthorUsername, refAuthorDisplayName, refAuthorAvatarURL sql.NullString
		var refAuthorDeletedAt sql.NullTime
		var refAuthorIsHardDeleted sql.NullBool
		var refIsSticker bool
		var sticker scannedSticker

		if err := rows.Scan(append([]any{
			&msg.ID, &msg.ChannelID, &msg.UserID, &msg.Content, &msg.EditedAt, &msg.CreatedAt, &msg.ReplyToID,
			&msg.EncryptionVersion, &msg.Ciphertext, &msg.SenderDeviceID, &msg.E2EEMetadata, &msg.ClientNonce,
			&authorID, &author.Username, &author.DisplayName, &author.AvatarURL, &author.Status, &author.DeletedAt, &author.IsHardDeleted,
			&refMsgID, &refMsgContent, &refIsSticker,
			&refAuthorID, &refAuthorUsername, &refAuthorDisplayName, &refAuthorAvatarURL, &refAuthorDeletedAt, &refAuthorIsHardDeleted,
		}, sticker.dest()...)...); err != nil {
			return nil, fmt.Errorf("failed to scan message row: %w", err)
		}

		if authorID.Valid {
			author.ID = authorID.String
			author.PasswordHash = ""
			msg.Author = &author
		}

		msg.Sticker = sticker.sticker()
		msg.ReferencedMessage = buildMessageReference(msg.ReplyToID, refMsgID, refMsgContent, refIsSticker, refAuthorID, refAuthorUsername, refAuthorDisplayName, refAuthorAvatarURL, refAuthorDeletedAt, refAuthorIsHardDeleted)

		messages = append(messages, msg)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("error iterating message rows: %w", err)
	}

	return messages, nil
}

// Update edits the message, replaces its mentions and records the edit, in one transaction; it fills message with what
// the row holds at that change.
func (r *sqliteMessageRepo) Update(ctx context.Context, message *models.Message) error {
	var changed *models.Message
	err := database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		if err := updateMessage(ctx, tx, message); err != nil {
			return err
		}
		if err := NewSQLiteMentionRepo(tx).DeleteByMessageID(ctx, message.ID); err != nil {
			return err
		}
		if err := NewSQLiteRoleMentionRepo(tx).DeleteByMessageID(ctx, message.ID); err != nil {
			return err
		}
		if err := saveMentions(ctx, tx, message); err != nil {
			return err
		}
		position, err := channelChangeLog.record(ctx, tx, message.ID, changeEdit)
		if err != nil {
			return err
		}
		if changed, err = loadMessage(ctx, tx, message.ID); err != nil {
			return err
		}
		changed.Mentions, changed.RoleMentions, changed.ChangePosition = message.Mentions, message.RoleMentions, position
		return nil
	})
	if err != nil {
		return err
	}
	*message = *changed
	return nil
}

// loadMessage reads a message with its files and reactions, mentions aside.
func loadMessage(ctx context.Context, tx *sql.Tx, id string) (*models.Message, error) {
	message, err := NewSQLiteMessageRepo(tx).GetByID(ctx, id)
	if err != nil {
		return nil, err
	}
	if message.Attachments, err = NewSQLiteAttachmentRepo(tx).GetByMessageID(ctx, id); err != nil {
		return nil, err
	}
	if message.Attachments == nil {
		message.Attachments = []models.Attachment{}
	}
	if message.Reactions, err = reactionGroups(ctx, tx, channelReactions, id); err != nil {
		return nil, err
	}
	return message, nil
}

func updateMessage(ctx context.Context, tx *sql.Tx, message *models.Message) error {
	now := time.Now()

	// The version the caller wants the row to end up at — which is not necessarily the one it has.
	// A server can toggle E2EE between a message being written and being edited, so the row has to
	// move to the edit's version and drop the other representation. Writing one side while leaving
	// the version and the other side stale is how an edit either vanished or wiped the original.
	var result sql.Result
	var err error
	if message.EncryptionVersion == 1 {
		result, err = tx.ExecContext(ctx,
			`UPDATE messages
			 SET encryption_version = 1, ciphertext = ?, sender_device_id = ?, e2ee_metadata = ?,
			     content = NULL, edited_at = ?
			 WHERE id = ?`,
			message.Ciphertext, message.SenderDeviceID, message.E2EEMetadata, now, message.ID,
		)
	} else {
		result, err = tx.ExecContext(ctx,
			`UPDATE messages
			 SET encryption_version = 0, content = ?, ciphertext = NULL, sender_device_id = NULL,
			     e2ee_metadata = NULL, edited_at = ?
			 WHERE id = ?`,
			message.Content, now, message.ID,
		)
	}
	if err != nil {
		return fmt.Errorf("failed to update message: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("failed to check rows affected: %w", err)
	}
	if affected == 0 {
		return pkg.ErrNotFound
	}
	return nil
}

// Delete removes the message, takes it off every reader's unread count and read mark and records the delete, in one
// transaction; it fills the change position.
func (r *sqliteMessageRepo) Delete(ctx context.Context, message *models.Message) error {
	return database.InTx(ctx, r.db, func(tx *sql.Tx) error {
		position, err := channelChangeLog.record(ctx, tx, message.ID, changeDelete)
		if err != nil {
			return err
		}
		if err := NewSQLiteReadStateRepo(tx).PrepareMessageDelete(ctx, message.ID); err != nil {
			return err
		}
		// Attachments CASCADE-deleted. Reply references preserved (no FK):
		// reply_to_id stays, LEFT JOIN returns NULL -> frontend shows "deleted message".
		if _, err := tx.ExecContext(ctx, `DELETE FROM messages WHERE id = ?`, message.ID); err != nil {
			return fmt.Errorf("failed to delete message: %w", err)
		}
		message.ChangePosition = position
		return nil
	})
}

// buildMessageReference builds a MessageReference from LEFT JOIN results.
//
// Three cases:
// 1. replyToID nil -> not a reply -> nil
// 2. replyToID set, refMsgID NULL -> referenced message deleted -> empty ref with ID only
// 3. replyToID set, refMsgID set -> full reference with author + content
func buildMessageReference(
	replyToID *string,
	refMsgID, refMsgContent sql.NullString,
	refIsSticker bool,
	refAuthorID, refAuthorUsername, refAuthorDisplayName, refAuthorAvatarURL sql.NullString,
	refAuthorDeletedAt sql.NullTime,
	refAuthorIsHardDeleted sql.NullBool,
) *models.MessageReference {
	if replyToID == nil {
		return nil
	}

	ref := &models.MessageReference{
		ID: *replyToID,
	}

	if refMsgID.Valid {
		ref.Sticker = refIsSticker
		if refMsgContent.Valid {
			ref.Content = &refMsgContent.String
		}

		if refAuthorID.Valid {
			refAuthor := &models.User{
				ID:       refAuthorID.String,
				Username: refAuthorUsername.String,
			}
			if refAuthorDisplayName.Valid {
				refAuthor.DisplayName = &refAuthorDisplayName.String
			}
			if refAuthorAvatarURL.Valid {
				refAuthor.AvatarURL = &refAuthorAvatarURL.String
			}
			if refAuthorDeletedAt.Valid {
				t := refAuthorDeletedAt.Time
				refAuthor.DeletedAt = &t
			}
			if refAuthorIsHardDeleted.Valid {
				refAuthor.IsHardDeleted = refAuthorIsHardDeleted.Bool
			}
			ref.Author = refAuthor
		}
	}
	// refMsgID invalid -> referenced message deleted, Author and Content stay nil

	return ref
}
