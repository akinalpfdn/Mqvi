package repository

import (
	"context"
	"database/sql"
	"fmt"
)

// Membership is sufficient for voluntary participation. A ring has tighter
// restrictions and must never imply that a peer is online or a friend.
type GroupCallMember struct {
	Membership string
	Ring, Push bool
}

// Only call creation needs the complete roster. All other checks read one member.
func GroupCallRoster(ctx context.Context, db *sql.DB, group, caller, onlyUser string) (map[string]GroupCallMember, error) {
	query := `SELECT m.user_id,m.id,
    m.muted=0 AND u.pref_status NOT IN ('offline','dnd') AND NOT EXISTS(
     SELECT 1 FROM friendships f WHERE f.status='blocked' AND
       ((f.user_id=?2 AND f.friend_id=m.user_id) OR (f.friend_id=?2 AND f.user_id=m.user_id))),
    EXISTS(SELECT 1 FROM push_tokens p WHERE p.user_id=m.user_id AND p.group_calls=1
      AND p.device_id<>'' AND p.session_id<>'' AND ((p.platform='ios' AND p.token_type='apns_voip')
        OR (p.platform='android' AND p.token_type='fcm')))
   FROM group_dm_members m JOIN users u ON u.id=m.user_id
   WHERE m.group_id=?1 AND u.deleted_at IS NULL AND u.is_platform_banned=0`
	args := []any{group, caller}
	if onlyUser != "" {
		query += " AND m.user_id=?3"
		args = append(args, onlyUser)
	}
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("read group call roster: %w", err)
	}
	defer rows.Close()
	out := make(map[string]GroupCallMember)
	for rows.Next() {
		var user string
		var m GroupCallMember
		if err := rows.Scan(&user, &m.Membership, &m.Ring, &m.Push); err != nil {
			return nil, fmt.Errorf("read group call member: %w", err)
		}
		out[user] = m
	}
	return out, rows.Err()
}
