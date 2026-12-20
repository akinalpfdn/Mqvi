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

type sqliteGroupDMRepo struct{ db database.TxQuerier }

func NewSQLiteGroupDMRepo(db *sql.DB) GroupDMRepository {
	return &sqliteGroupDMRepo{db}
}

func NewSQLiteGroupDMWriter(tx *sql.Tx) GroupDMWriter {
	return &sqliteGroupDMRepo{tx}
}

func (r *sqliteGroupDMRepo) ForMember(ctx context.Context, groupID, userID string) (*models.GroupDM, error) {
	rows, err := r.db.QueryContext(ctx, `
        SELECT g.id, g.name, g.description, g.avatar_url, g.owner_id, g.revision, g.created_at,
               m.id, m.user_id, m.is_admin, m.joined_at, p.username,p.display_name,p.avatar_url,p.deleted_at
        FROM group_dms g
        JOIN group_dm_members me ON me.group_id=g.id AND me.user_id=?
        JOIN users u ON u.id=me.user_id AND u.deleted_at IS NULL AND u.is_platform_banned=0
        JOIN group_dm_members m ON m.group_id=g.id JOIN users p ON p.id=m.user_id
        WHERE g.id=? ORDER BY m.join_order`, userID, groupID)
	if err != nil {
		return nil, fmt.Errorf("read group roster: %w", err)
	}
	defer rows.Close()
	var g models.GroupDM
	for rows.Next() {
		var m models.GroupDMMember
		if err := rows.Scan(&g.ID, &g.Name, &g.Description, &g.AvatarURL, &g.OwnerID, &g.Revision, &g.CreatedAt,
			&m.ID, &m.UserID, &m.IsAdmin, &m.JoinedAt, &m.Username, &m.DisplayName, &m.AvatarURL, &m.DeletedAt); err != nil {
			return nil, fmt.Errorf("scan group roster: %w", err)
		}
		g.Members = append(g.Members, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate group roster: %w", err)
	}
	if len(g.Members) == 0 {
		return nil, pkg.ErrNotFound
	}
	return &g, nil
}

// Both transaction paths start with a write. A deferred SQLite transaction
// that reads first could lose a WAL snapshot upgrade to a concurrent writer.
func (r *sqliteGroupDMRepo) ReserveCreation(ctx context.Context, creatorID, nonce string) (string, error) {
	var creator string
	err := r.db.QueryRowContext(ctx, `
        INSERT INTO group_dm_creations(creator_id, nonce)
        SELECT id, ? FROM users WHERE id=? AND deleted_at IS NULL AND is_platform_banned=0
        ON CONFLICT(creator_id,nonce) DO NOTHING RETURNING creator_id`, nonce, creatorID).Scan(&creator)
	if err == nil {
		return "", nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("reserve group creation: %w", err)
	}
	var id sql.NullString
	err = r.db.QueryRowContext(ctx, `SELECT group_id FROM group_dm_creations WHERE creator_id=? AND nonce=?`, creatorID, nonce).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", pkg.ErrForbidden
	}
	if err != nil {
		return "", fmt.Errorf("read group creation: %w", err)
	}
	if !id.Valid {
		return "", pkg.ErrConflict
	}
	return id.String, nil
}

func (r *sqliteGroupDMRepo) Create(ctx context.Context, groupID, ownerID, name, nonce string) error {
	if _, err := r.db.ExecContext(ctx, `INSERT INTO group_dms(id,name,owner_id) VALUES(?,?,?)`, groupID, name, ownerID); err != nil {
		return fmt.Errorf("create group: %w", err)
	}
	if _, err := r.db.ExecContext(ctx, `INSERT INTO group_dm_members(group_id,user_id) VALUES(?,?)`, groupID, ownerID); err != nil {
		return fmt.Errorf("insert group owner: %w", err)
	}
	return r.change(ctx, `UPDATE group_dm_creations SET group_id=? WHERE creator_id=? AND nonce=? AND group_id IS NULL`, groupID, ownerID, nonce)
}

func (r *sqliteGroupDMRepo) LockRoster(ctx context.Context, groupID string) error {
	// Acquire the write lock before authorization without advancing the revision.
	_, err := r.db.ExecContext(ctx, `UPDATE group_dms SET revision=revision WHERE id=?`, groupID)
	if err != nil {
		return fmt.Errorf("lock group roster: %w", err)
	}
	return nil
}

func (r *sqliteGroupDMRepo) AddFriend(ctx context.Context, groupID, actorID, friendID string, initial bool) error {
	// A reverse-direction block takes precedence over an accepted row.
	var id string
	err := r.db.QueryRowContext(ctx, `
        INSERT INTO group_dm_members(group_id,user_id)
        SELECT ?, u.id FROM users u
        WHERE u.id=? AND u.deleted_at IS NULL AND u.is_platform_banned=0
          AND NOT EXISTS (SELECT 1 FROM group_dm_departures WHERE group_id=?1 AND user_id=u.id)
          AND EXISTS (SELECT 1 FROM friendships WHERE status='accepted'
             AND ((user_id=? AND friend_id=u.id) OR (friend_id=? AND user_id=u.id)))
          AND NOT EXISTS (SELECT 1 FROM friendships WHERE status='blocked'
             AND ((user_id=? AND friend_id=u.id) OR (friend_id=? AND user_id=u.id)))
        RETURNING id`, groupID, friendID, actorID, actorID, actorID, actorID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return pkg.ErrForbidden
	}
	if err != nil {
		return fmt.Errorf("add group friend: %w", err)
	}
	if !initial {
		return r.change(ctx, `INSERT INTO group_dm_messages(group_id,seq,user_id,kind)
			SELECT group_id,start_seq+1,user_id,'joined' FROM group_dm_members WHERE id=?`, id)
	}
	return nil
}

func (r *sqliteGroupDMRepo) SetAdmin(ctx context.Context, groupID, memberID string, admin bool) error {
	return r.change(ctx, `UPDATE group_dm_members SET is_admin=? WHERE group_id=? AND id=?`, admin, groupID, memberID)
}

func (r *sqliteGroupDMRepo) Transfer(ctx context.Context, groupID, ownerID string) error {
	return r.change(ctx, `UPDATE group_dms SET owner_id=? WHERE id=? AND EXISTS
        (SELECT 1 FROM users WHERE id=? AND deleted_at IS NULL AND is_platform_banned=0)`, ownerID, groupID, ownerID)
}

func (r *sqliteGroupDMRepo) Remove(ctx context.Context, groupID, memberID string) error {
	// group_dm_departure advances the revision on every deletion path.
	return r.change(ctx, `DELETE FROM group_dm_members WHERE group_id=? AND id=?`, groupID, memberID)
}

func (r *sqliteGroupDMRepo) AdvanceRevision(ctx context.Context, groupID string) error {
	return r.change(ctx, `UPDATE group_dms SET revision=revision+1 WHERE id=?`, groupID)
}

func (r *sqliteGroupDMRepo) change(ctx context.Context, query string, args ...any) error {
	res, err := r.db.ExecContext(ctx, query, args...)
	if err != nil {
		return fmt.Errorf("update group membership: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("count group changes: %w", err)
	}
	if n != 1 {
		return pkg.ErrConflict
	}
	return nil
}
