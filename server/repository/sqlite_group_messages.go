package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

// All reads here share the transaction that authorized the actor.
type GroupMessages struct{ tx *sql.Tx }

func NewGroupMessages(tx *sql.Tx) GroupMessages { return GroupMessages{tx} }

const groupMessagesSelect = `SELECT m.id,m.group_id,m.seq,coalesce(m.user_id,''),m.kind,m.content,m.pinned,m.created_at,m.edited_at,
 coalesce(q.id,''),coalesce(q.user_id,''),coalesce(q.content,''),coalesce(q.deleted,0),q.sticker_id IS NOT NULL,
 coalesce(u.username,''),u.display_name,u.avatar_url,u.deleted_at,
 coalesce(v.username,''),v.display_name,v.avatar_url,v.deleted_at,
 (SELECT json_group_array(json_object('filename',a.filename,'file_url',a.file_url,'file_size',a.file_size,'mime_type',a.mime_type))
    FROM group_dm_attachments a WHERE a.message_id=m.id),
 (SELECT json_group_array(json_object('emoji',r.emoji,'user_id',u.user_id))
    FROM group_dm_reactions r JOIN group_dm_members u ON u.id=r.member_id WHERE r.message_id=m.id),
 ` + messageStickerColumns + `
 FROM group_dm_messages m ` + messageStickerJoin + ` LEFT JOIN group_dm_messages q ON q.group_id=m.group_id AND q.id=m.reply_to
 LEFT JOIN users u ON u.id=m.user_id LEFT JOIN users v ON v.id=q.user_id
 WHERE m.group_id=? AND m.deleted=0`

func scanGroupMessage(row interface{ Scan(...any) error }) (models.GroupMessage, error) {
	var m models.GroupMessage
	var q models.GroupQuote
	var files, reactions string
	var sticker scannedSticker
	err := row.Scan(append([]any{&m.ID, &m.GroupID, &m.Seq, &m.UserID, &m.Kind, &m.Content, &m.Pinned, &m.CreatedAt, &m.EditedAt,
		&q.ID, &q.UserID, &q.Content, &q.Deleted, &q.Sticker,
		&m.Author.Username, &m.Author.DisplayName, &m.Author.AvatarURL, &m.Author.DeletedAt,
		&q.Author.Username, &q.Author.DisplayName, &q.Author.AvatarURL, &q.Author.DeletedAt, &files, &reactions}, sticker.dest()...)...)
	if errors.Is(err, sql.ErrNoRows) {
		return m, pkg.ErrNotFound
	}
	if err != nil {
		return m, fmt.Errorf("read group message: %w", err)
	}
	if q.ID != "" {
		m.Reply = &q
	}
	m.Sticker = sticker.sticker()
	if err = json.Unmarshal([]byte(files), &m.Attachments); err != nil {
		return m, err
	}
	if err = json.Unmarshal([]byte(reactions), &m.Reactions); err != nil {
		return m, err
	}
	return m, nil
}

func (r GroupMessages) Get(ctx context.Context, group, id string) (models.GroupMessage, error) {
	return scanGroupMessage(r.tx.QueryRowContext(ctx, groupMessagesSelect+" AND m.id=?", group, id))
}

func (r GroupMessages) Page(ctx context.Context, group string, filter models.GroupPageQuery, out *models.GroupHistory) error {
	query := groupMessagesSelect
	args := []any{group}
	if filter.Before > 0 {
		query += " AND m.seq<?"
		args = append(args, filter.Before)
	}
	if filter.After > 0 {
		query += " AND m.seq>?"
		args = append(args, filter.After)
	}
	if filter.Pinned {
		query += " AND m.pinned=1"
	}
	if filter.Search != "" {
		term := sanitizeFTSQuery(filter.Search)
		if term == "" {
			return pkg.ErrBadRequest
		}
		query += " AND m.sticker_id IS NULL AND m.rowid IN (SELECT rowid FROM group_dm_fts WHERE group_dm_fts MATCH ?)"
		args = append(args, term)
	}
	query += " ORDER BY m.seq"
	if filter.After == 0 {
		query += " DESC"
	}
	rows, err := r.tx.QueryContext(ctx, query+" LIMIT 51", args...)
	if err != nil {
		return fmt.Errorf("group history: %w", err)
	}
	defer rows.Close()
	out.Messages = []models.GroupMessage{}
	for rows.Next() {
		if len(out.Messages) == 50 {
			out.More = true
			break
		}
		msg, err := scanGroupMessage(rows)
		if err != nil {
			return err
		}
		out.Messages = append(out.Messages, msg)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if filter.After == 0 {
		slices.Reverse(out.Messages)
	}
	marks, err := r.tx.QueryContext(ctx, `SELECT user_id,start_seq,delivered_seq,read_seq FROM group_dm_members WHERE group_id=? ORDER BY join_order`, group)
	if err != nil {
		return err
	}
	defer marks.Close()
	for marks.Next() {
		var mark models.GroupReceipt
		if err := marks.Scan(&mark.UserID, &mark.StartSeq, &mark.Delivered, &mark.Read); err != nil {
			return err
		}
		out.Receipts = append(out.Receipts, mark)
	}
	return marks.Err()
}

// Keep nonce tombstones. A late retry must not resurrect a deleted message.
func (r GroupMessages) RetryID(ctx context.Context, group, user, nonce string) (string, error) {
	var id string
	var deleted bool
	err := r.tx.QueryRowContext(ctx, `SELECT id,deleted FROM group_dm_messages WHERE group_id=? AND user_id=? AND client_nonce=?`, group, user, nonce).Scan(&id, &deleted)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if deleted {
		return "", pkg.ErrConflict
	}
	return id, nil
}

func (r GroupMessages) Insert(ctx context.Context, group, user, id string, req models.SendGroupMessage, files []models.GroupAttachment) error {
	if req.StickerID != "" {
		if err := claimSticker(ctx, r.tx, user, &models.MessageSticker{ID: req.StickerID}); err != nil {
			return err
		}
	}
	_, err := r.tx.ExecContext(ctx, `INSERT INTO group_dm_messages(id,group_id,user_id,seq,content,client_nonce,reply_to,sticker_id)
 SELECT ?1,?2,?3,coalesce(max(seq),0)+1,?4,?5,nullif(?6,''),nullif(?7,'') FROM group_dm_messages WHERE group_id=?2`,
		id, group, user, req.Content, req.ClientNonce, req.ReplyTo, req.StickerID)
	if err != nil {
		return fmt.Errorf("insert group message: %w", err)
	}
	for _, a := range files {
		if _, err := r.tx.ExecContext(ctx, `INSERT INTO group_dm_attachments(message_id,uploader,filename,file_url,file_size,mime_type) VALUES(?,?,?,?,?,?)`, id, user, a.Filename, a.FileURL, a.FileSize, a.MimeType); err != nil {
			return fmt.Errorf("attach group file: %w", err)
		}
	}
	return nil
}

func (r GroupMessages) Edit(ctx context.Context, id, content string) error {
	_, err := r.tx.ExecContext(ctx, `UPDATE group_dm_messages SET content=?,edited_at=CURRENT_TIMESTAMP WHERE id=?`, content, id)
	return err
}
func (r GroupMessages) Delete(ctx context.Context, id string) error {
	_, err := r.tx.ExecContext(ctx, `UPDATE group_dm_messages SET content='',deleted=1,pinned=0,reply_to=NULL,sticker_id=NULL WHERE id=?`, id)
	return err
}
func (r GroupMessages) Pin(ctx context.Context, id string, pin bool) error {
	_, err := r.tx.ExecContext(ctx, `UPDATE group_dm_messages SET pinned=? WHERE id=?`, pin, id)
	return err
}
func (r GroupMessages) React(ctx context.Context, id, member, emoji string, add bool) error {
	if add {
		_, err := r.tx.ExecContext(ctx, `INSERT INTO group_dm_reactions(message_id,member_id,emoji) VALUES(?,?,?) ON CONFLICT DO NOTHING`, id, member, emoji)
		return err
	}
	_, err := r.tx.ExecContext(ctx, `DELETE FROM group_dm_reactions WHERE message_id=? AND member_id=? AND emoji=?`, id, member, emoji)
	return err
}
func (r GroupMessages) Acknowledge(ctx context.Context, member string, seq int64, read bool) (bool, error) {
	result, err := r.tx.ExecContext(ctx, `UPDATE group_dm_members SET delivered_seq=max(delivered_seq,?1),read_seq=iif(?2,max(read_seq,?1),read_seq)
 WHERE id=?3 AND start_seq<?1 AND (delivered_seq<?1 OR (?2 AND read_seq<?1))`, seq, read, member)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n > 0, err
}
func (r GroupMessages) Mute(ctx context.Context, member string, mute bool) error {
	_, err := r.tx.ExecContext(ctx, `UPDATE group_dm_members SET muted=? WHERE id=?`, mute, member)
	return err
}

func GroupPushEligible(ctx context.Context, db *sql.DB, member, user, group, message string) (bool, error) {
	var ok bool
	err := db.QueryRowContext(ctx, `SELECT EXISTS(
 SELECT 1 FROM group_dm_members m JOIN users u ON u.id=m.user_id
 JOIN group_dm_messages msg ON msg.group_id=m.group_id
 WHERE m.id=? AND m.user_id=? AND m.group_id=? AND msg.id=? AND msg.deleted=0
 AND msg.seq>max(m.read_seq,m.start_seq) AND m.muted=0 AND u.deleted_at IS NULL AND u.is_platform_banned=0)`, member, user, group, message).Scan(&ok)
	return ok, err
}

func (r *sqliteGroupDMRepo) HasGroupFile(ctx context.Context, user, path string) (bool, error) {
	var ok bool
	err := r.db.QueryRowContext(ctx, `SELECT EXISTS(
 SELECT 1 FROM group_dm_attachments a JOIN group_dm_messages m ON m.id=a.message_id
 JOIN group_dm_members me ON me.group_id=m.group_id JOIN users u ON u.id=me.user_id
 WHERE a.file_url=? AND me.user_id=? AND u.deleted_at IS NULL AND u.is_platform_banned=0 AND m.deleted=0)`, path, user).Scan(&ok)
	return ok, err
}

// Read before deleting, under the ban transaction's writer lock. Authors
// can have left a group that still displays their messages.
func (r GroupMessages) ModerationPeers(ctx context.Context, author string) ([]string, error) {
	return groupDMUserIDs(ctx, r.tx, `SELECT DISTINCT user_id FROM group_dm_members
 WHERE user_id<>?1 AND group_id IN (
   SELECT group_id FROM group_dm_messages WHERE user_id=?1 AND kind='message' AND deleted=0
 )`, author)
}

func (r GroupMessages) Moderate(ctx context.Context, id string) ([]string, error) {
	var group string
	err := r.tx.QueryRowContext(ctx, `UPDATE group_dm_messages SET content='',deleted=1,pinned=0,reply_to=NULL,sticker_id=NULL
 WHERE id=? AND kind='message' AND deleted=0 RETURNING group_id`, id).Scan(&group)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, pkg.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return groupDMUserIDs(ctx, r.tx, `SELECT user_id FROM group_dm_members WHERE group_id=?`, group)
}
