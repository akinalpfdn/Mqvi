package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

const groupDMPageSize = 50

func (r *sqliteGroupDMRepo) List(ctx context.Context, userID, after string) (*models.GroupDMPage, error) {
	rows, err := r.db.QueryContext(ctx, `
        SELECT g.id,g.name,me.id,g.revision,'','',me.muted,
               (SELECT count(*) FROM group_dm_messages x WHERE x.group_id=g.id AND x.deleted=0
                    AND x.kind='message' AND x.user_id<>me.user_id AND x.seq>max(me.start_seq,me.read_seq)),
               coalesce(last.seq,0),coalesce(last.user_id,''),coalesce(last.content,''),coalesce(last.kind,''),last.sticker_id IS NOT NULL,last.created_at,g.created_at,
               iif(author.deleted_at IS NULL,coalesce(nullif(author.display_name,''),author.username,''),''),g.avatar_url,
               iif(last.kind='message' AND instr(last.content,'<@')>0,
                   (SELECT json_group_array(json_object('id',named.id,'deleted_at',named.deleted_at,
                             'username',iif(named.deleted_at IS NULL,named.username,''),
                             'display_name',iif(named.deleted_at IS NULL,nullif(named.display_name,''),NULL)))
                      FROM group_dm_members m JOIN users named ON named.id=m.user_id
                     WHERE m.group_id=g.id AND instr(last.content,'<@'||m.user_id||'>')>0),NULL)
          FROM group_dm_members me JOIN group_dms g ON g.id=me.group_id
          JOIN users u ON u.id=me.user_id
          LEFT JOIN group_dm_messages last ON last.group_id=g.id AND last.seq=(
            SELECT max(seq) FROM group_dm_messages WHERE group_id=g.id AND deleted=0)
          LEFT JOIN users author ON author.id=last.user_id
         WHERE me.user_id=?1 AND me.group_id>?2 AND u.deleted_at IS NULL AND u.is_platform_banned=0
        UNION ALL
        SELECT g.id,g.name,'',0,i.id,m.user_id,0,0,0,'','','',0,NULL,NULL,'',NULL,NULL
          FROM group_dm_returns i JOIN group_dms g ON g.id=i.group_id
          JOIN group_dm_members m ON m.id=i.sender_member_id AND m.group_id=g.id
          JOIN users u ON u.id=i.user_id
          JOIN users sender ON sender.id=m.user_id
          JOIN friendships f ON f.id=i.friendship_id AND f.status='accepted'
         WHERE i.user_id=?1 AND i.group_id>?2 AND u.deleted_at IS NULL AND u.is_platform_banned=0
           AND sender.deleted_at IS NULL AND sender.is_platform_banned=0
           AND (m.is_admin=1 OR m.user_id=g.owner_id)
           AND NOT EXISTS (SELECT 1 FROM friendships WHERE status='blocked'
             AND ((user_id=?1 AND friend_id=m.user_id) OR (friend_id=?1 AND user_id=m.user_id)))
        ORDER BY 1 LIMIT ?3`, userID, after, groupDMPageSize+1)
	if err != nil {
		return nil, fmt.Errorf("list group DMs: %w", err)
	}
	defer rows.Close()
	page := &models.GroupDMPage{Items: []models.GroupDMIndexItem{}}
	for rows.Next() {
		var item models.GroupDMIndexItem
		var preview models.GroupPreview
		var created sql.NullTime
		var mentions sql.NullString
		if err := rows.Scan(&item.ID, &item.Name, &item.MembershipID, &item.Revision, &item.InvitationID, &item.InvitedBy,
			&item.Muted, &item.Unread, &preview.Seq, &preview.UserID, &preview.Content, &preview.Kind, &preview.Sticker, &created, &item.CreatedAt, &preview.AuthorName, &item.AvatarURL, &mentions); err != nil {
			return nil, fmt.Errorf("scan group index: %w", err)
		}
		if mentions.Valid {
			if err := json.Unmarshal([]byte(mentions.String), &preview.Mentions); err != nil {
				return nil, fmt.Errorf("read who the last message of group %s mentions: %w", item.ID, err)
			}
		}
		if created.Valid {
			preview.CreatedAt = created.Time
			item.LastMessage = &preview
		}
		if len(page.Items) == groupDMPageSize {
			page.Next = page.Items[groupDMPageSize-1].ID
			break
		}
		page.Items = append(page.Items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate group index: %w", err)
	}
	return page, nil
}

func (r *sqliteGroupDMRepo) UpdateInfo(ctx context.Context, groupID, name, description string, avatar *string) error {
	return r.change(ctx, `UPDATE group_dms SET name=?,description=?,avatar_url=?,revision=revision+1 WHERE id=?`, name, description, avatar, groupID)
}

func (r *sqliteGroupDMRepo) RememberDeparture(ctx context.Context, groupID, userID string) error {
	_, err := r.db.ExecContext(ctx, `INSERT INTO group_dm_departures(group_id,user_id) VALUES(?,?) ON CONFLICT DO NOTHING`, groupID, userID)
	if err != nil {
		return fmt.Errorf("remember voluntary departure: %w", err)
	}
	return nil
}

// A prior departure is a durable consent boundary. Never fall back to a
// direct add when a return invitation fails validation.
func (r *sqliteGroupDMRepo) InviteReturning(ctx context.Context, groupID, actorID, friendID string) (bool, error) {
	var returning bool
	if err := r.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM group_dm_departures WHERE group_id=? AND user_id=?)`, groupID, friendID).Scan(&returning); err != nil {
		return false, fmt.Errorf("look up group departure: %w", err)
	}
	if !returning {
		return false, nil
	}
	var id string
	err := r.db.QueryRowContext(ctx, `
        INSERT INTO group_dm_returns(group_id,user_id,sender_member_id,friendship_id)
        SELECT ?1,?3,m.id,f.id FROM group_dm_members m
          JOIN users u ON u.id=?3 AND u.deleted_at IS NULL AND u.is_platform_banned=0
          JOIN friendships f ON f.status='accepted' AND ((f.user_id=?2 AND f.friend_id=?3) OR (f.user_id=?3 AND f.friend_id=?2))
         WHERE m.group_id=?1 AND m.user_id=?2
           AND NOT EXISTS (SELECT 1 FROM friendships WHERE status='blocked'
             AND ((user_id=?2 AND friend_id=?3) OR (user_id=?3 AND friend_id=?2)))
        LIMIT 1 ON CONFLICT(group_id,user_id) DO NOTHING RETURNING id`, groupID, actorID, friendID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return false, pkg.ErrForbidden
	}
	if err != nil {
		return false, fmt.Errorf("invite returning member: %w", err)
	}
	return true, nil
}

// DELETE RETURNING claims the invitation before reading permissions. A failed
// acceptance rolls the delete back, so a full group can be retried later.
func (r *sqliteGroupDMRepo) TakeInvitation(ctx context.Context, inviteID, userID string) (string, string, error) {
	var groupID, senderID string
	err := r.db.QueryRowContext(ctx, `DELETE FROM group_dm_returns WHERE id=? AND user_id=?
        RETURNING group_id,(SELECT user_id FROM group_dm_members WHERE id=sender_member_id AND group_id=group_dm_returns.group_id)`, inviteID, userID).Scan(&groupID, &senderID)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", pkg.ErrNotFound
	}
	if err != nil {
		return "", "", fmt.Errorf("claim group invitation: %w", err)
	}
	return groupID, senderID, nil
}

func (r *sqliteGroupDMRepo) PendingUsers(ctx context.Context, groupID, senderID string) ([]string, error) {
	return groupDMUserIDs(ctx, r.db, `SELECT i.user_id FROM group_dm_returns i JOIN group_dm_members m ON m.id=i.sender_member_id WHERE i.group_id=?1 AND (?2='' OR m.user_id=?2)`, groupID, senderID)
}

func (r *sqliteGroupDMRepo) AllowReturn(ctx context.Context, groupID, userID string) error {
	return r.change(ctx, `DELETE FROM group_dm_departures WHERE group_id=? AND user_id=?`, groupID, userID)
}

func groupDMUserIDs(ctx context.Context, db database.TxQuerier, query string, args ...any) ([]string, error) {
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("read group sync audience: %w", err)
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan group sync audience: %w", err)
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}
