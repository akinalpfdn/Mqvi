package repository

import (
	"context"
	"fmt"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
)

type sqliteReadStateRepo struct {
	db database.TxQuerier
}

func NewSQLiteReadStateRepo(db database.TxQuerier) ReadStateRepository {
	return &sqliteReadStateRepo{db: db}
}

func (r *sqliteReadStateRepo) Upsert(ctx context.Context, userID, channelID, messageID string) error {
	// Mark-as-read path: reset unread_count to 0 alongside watermark update.
	query := `
		INSERT INTO channel_reads (user_id, channel_id, last_read_message_id, last_read_at, unread_count)
		VALUES (?, ?, ?, CURRENT_TIMESTAMP, 0)
		ON CONFLICT(user_id, channel_id)
		DO UPDATE SET last_read_message_id = excluded.last_read_message_id,
		              last_read_at = excluded.last_read_at,
		              unread_count = 0`

	_, err := r.db.ExecContext(ctx, query, userID, channelID, messageID)
	if err != nil {
		return fmt.Errorf("failed to upsert read state: %w", err)
	}
	return nil
}

// blockedAuthorFilter excludes readers who blocked the author: a blocked user's
// message is hidden client-side, so it must not count as unread either.
// Bind the author id once for the subquery. friendships: user_id = blocker.
const blockedAuthorFilter = `
		  AND user_id NOT IN (
		      SELECT user_id FROM friendships WHERE status = 'blocked' AND friend_id = ?
		  )`

// IncrementUnreadCounts bumps unread_count for every existing channel_reads
// row in this channel except the message author's and anyone who blocked them.
func (r *sqliteReadStateRepo) IncrementUnreadCounts(ctx context.Context, channelID, excludeUserID string) error {
	query := `
		UPDATE channel_reads
		SET unread_count = unread_count + 1
		WHERE channel_id = ? AND user_id != ?` + blockedAuthorFilter

	_, err := r.db.ExecContext(ctx, query, channelID, excludeUserID, excludeUserID)
	if err != nil {
		return fmt.Errorf("failed to increment unread counts: %w", err)
	}
	return nil
}

// doomed selects the messages a delete is about to remove, on the given alias; its key is bound as ?1.
type doomed func(alias string) string

func doomedMessage(alias string) string { return alias + ".id = ?1" }
func doomedAuthor(alias string) string  { return alias + ".user_id = ?1" }

// PrepareMessageDelete takes the message about to be deleted off every unread count and read mark.
func (r *sqliteReadStateRepo) PrepareMessageDelete(ctx context.Context, messageID string) error {
	return r.prepareDelete(ctx, doomedMessage, messageID)
}

// PrepareAuthorMessagesDelete takes every channel message of the author off every unread count and read mark.
func (r *sqliteReadStateRepo) PrepareAuthorMessagesDelete(ctx context.Context, authorID string) error {
	return r.prepareDelete(ctx, doomedAuthor, authorID)
}

// prepareDelete runs inside the deleting transaction, before the DELETE: the doomed messages and the read marks still
// exist, so "counted for this reader" is decided as the counter does — after the mark in (created_at, rowid)
// order, written by someone else, its author not blocked by the reader (#44). A mark whose message was deleted before
// marks were moved off doomed messages falls back to the mark's clock time.
//
// Blocks: messages.created_at is whole seconds while a block carries sub-second precision, so a block inside the
// message's second counts as "before" (the counter never rose and is not lowered). Blocks are written from Go as a UTC
// time.Time, which the driver stores as time.String() ("2006-01-02 15:04:05.999999999 +0000 UTC") — a layout datetime()
// cannot read — so its first 19 characters are compared with the message's second. Known drift, accepted: an unblock
// deletes the friendship row, so a message hidden at arrival and later deleted lowers a counter it never raised. It heals
// on the next mark-as-read.
//
// Read marks on doomed messages then move to the latest surviving message before them (none: no mark, which counts
// everything — the same set), so later deletes still know the reader's position.
func (r *sqliteReadStateRepo) prepareDelete(ctx context.Context, which doomed, key string) error {
	uncount := `
		UPDATE channel_reads AS cr
		SET unread_count = MAX(0, cr.unread_count - (
		    SELECT COUNT(*) FROM messages m
		    WHERE m.channel_id = cr.channel_id
		      AND ` + which("m") + `
		      AND m.user_id != cr.user_id
		      AND (cr.last_read_message_id IS NULL
		           OR (m.created_at, m.rowid) >
		              (SELECT p.created_at, p.rowid FROM messages p WHERE p.id = cr.last_read_message_id)
		           OR (NOT EXISTS (SELECT 1 FROM messages p WHERE p.id = cr.last_read_message_id)
		               AND m.created_at > cr.last_read_at))
		      AND NOT EXISTS (
		          SELECT 1 FROM friendships f
		          WHERE f.user_id = cr.user_id AND f.friend_id = m.user_id AND f.status = 'blocked'
		            AND substr(f.created_at, 1, 19) < datetime(m.created_at, '+1 second'))))
		WHERE cr.unread_count > 0
		  AND cr.channel_id IN (SELECT m.channel_id FROM messages m WHERE ` + which("m") + `)`
	if _, err := r.db.ExecContext(ctx, uncount, key); err != nil {
		return fmt.Errorf("failed to lower unread counts before a delete: %w", err)
	}

	moveMarks := `
		UPDATE channel_reads AS cr
		SET last_read_message_id = (
		    SELECT s.id FROM messages s, messages p
		    WHERE p.id = cr.last_read_message_id
		      AND s.channel_id = p.channel_id
		      AND NOT (` + which("s") + `)
		      AND (s.created_at, s.rowid) < (p.created_at, p.rowid)
		    ORDER BY s.created_at DESC, s.rowid DESC
		    LIMIT 1)
		WHERE cr.last_read_message_id IN (SELECT m.id FROM messages m WHERE ` + which("m") + `)`
	if _, err := r.db.ExecContext(ctx, moveMarks, key); err != nil {
		return fmt.Errorf("failed to move read marks before a delete: %w", err)
	}
	return nil
}

// GetUnreadCounts returns per-channel unread counts + mention watermarks.
// Returns rows when unread_count > 0 OR a mention watermark is set (so the watermark survives refresh).
func (r *sqliteReadStateRepo) GetUnreadCounts(ctx context.Context, userID, serverID string) ([]models.UnreadInfo, error) {
	query := `
		SELECT id, unread_count, last_mention_seen_at, last_mention_seen_message_id FROM (
			SELECT c.id,
			       CASE WHEN cr.user_id IS NOT NULL
			            THEN cr.unread_count
			            ELSE (SELECT COUNT(*) FROM messages m
			                  WHERE m.channel_id = c.id
			                    AND m.user_id != ?
			                    AND m.user_id NOT IN (
			                        SELECT friend_id FROM friendships
			                        WHERE status = 'blocked' AND user_id = ?
			                    ))
			       END as unread_count,
			       cr.last_mention_seen_at as last_mention_seen_at,
			       cr.last_mention_seen_message_id as last_mention_seen_message_id
			FROM channels c
			LEFT JOIN channel_reads cr ON cr.channel_id = c.id AND cr.user_id = ?
			WHERE c.type = 'text' AND c.server_id = ?
		) WHERE unread_count > 0 OR last_mention_seen_at IS NOT NULL`

	rows, err := r.db.QueryContext(ctx, query, userID, userID, userID, serverID)
	if err != nil {
		return nil, fmt.Errorf("failed to get unread counts: %w", err)
	}
	defer rows.Close()

	var unreads []models.UnreadInfo
	for rows.Next() {
		var info models.UnreadInfo
		if err := rows.Scan(
			&info.ChannelID,
			&info.UnreadCount,
			&info.LastMentionSeenAt,
			&info.LastMentionSeenMessageID,
		); err != nil {
			return nil, fmt.Errorf("failed to scan unread info: %w", err)
		}
		unreads = append(unreads, info)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("error iterating unread rows: %w", err)
	}

	if unreads == nil {
		unreads = []models.UnreadInfo{}
	}

	return unreads, nil
}

// SetMentionSeen advances the (created_at, message_id) tuple watermark.
// Channel-guarded via id+channel_id match in the SELECT; monotonic via lex compare.
func (r *sqliteReadStateRepo) SetMentionSeen(ctx context.Context, userID, channelID, mentionMessageID string) error {
	query := `
		INSERT INTO channel_reads (
		    user_id, channel_id,
		    last_mention_seen_at, last_mention_seen_message_id,
		    unread_count
		)
		SELECT ?, ?, m.created_at, m.id,
		       (SELECT COUNT(*) FROM messages WHERE channel_id = ? AND user_id != ?)
		FROM messages m
		WHERE m.id = ? AND m.channel_id = ?
		ON CONFLICT(user_id, channel_id)
		DO UPDATE SET last_mention_seen_at = excluded.last_mention_seen_at,
		              last_mention_seen_message_id = excluded.last_mention_seen_message_id
		WHERE channel_reads.last_mention_seen_at IS NULL
		   OR excluded.last_mention_seen_at > channel_reads.last_mention_seen_at
		   OR (excluded.last_mention_seen_at = channel_reads.last_mention_seen_at
		       AND excluded.last_mention_seen_message_id > channel_reads.last_mention_seen_message_id)`

	_, err := r.db.ExecContext(ctx, query,
		userID, channelID,
		channelID, userID,
		mentionMessageID, channelID,
	)
	if err != nil {
		return fmt.Errorf("failed to set mention seen watermark: %w", err)
	}
	return nil
}

// MarkAllRead marks all text channels in a server as read for the user.
// Channels with no messages are skipped (INNER JOIN). Resets unread_count to 0.
func (r *sqliteReadStateRepo) MarkAllRead(ctx context.Context, userID, serverID string) error {
	query := `
		INSERT INTO channel_reads (user_id, channel_id, last_read_message_id, last_read_at, unread_count)
		SELECT ?, c.id, latest.id, CURRENT_TIMESTAMP, 0
		FROM channels c
		INNER JOIN (
			SELECT channel_id, id
			FROM messages m1
			WHERE m1.created_at = (
				SELECT MAX(m2.created_at) FROM messages m2 WHERE m2.channel_id = m1.channel_id
			)
		) latest ON latest.channel_id = c.id
		WHERE c.server_id = ? AND c.type = 'text'
		ON CONFLICT(user_id, channel_id)
		DO UPDATE SET last_read_message_id = excluded.last_read_message_id,
		              last_read_at = excluded.last_read_at,
		              unread_count = 0`

	_, err := r.db.ExecContext(ctx, query, userID, serverID)
	if err != nil {
		return fmt.Errorf("failed to mark all channels as read: %w", err)
	}
	return nil
}
