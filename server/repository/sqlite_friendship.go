// Package repository — FriendshipRepository SQLite implementation.
//
// Friendships are stored as one-directional rows (user_id -> friend_id).
// Accepted friends use a bidirectional UNION query.
package repository

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

type sqliteFriendshipRepo struct {
	db database.TxQuerier
}

func NewSQLiteFriendshipRepo(db database.TxQuerier) FriendshipRepository {
	return &sqliteFriendshipRepo{db: db}
}

func (r *sqliteFriendshipRepo) Create(ctx context.Context, f *models.Friendship) error {
	query := `INSERT INTO friendships (id, user_id, friend_id, status, created_at, updated_at)
	          VALUES (?, ?, ?, ?, ?, ?)`

	_, err := r.db.ExecContext(ctx, query, f.ID, f.UserID, f.FriendID, f.Status, f.CreatedAt, f.UpdatedAt)
	if err != nil {
		return fmt.Errorf("friendship create: %w", err)
	}
	return nil
}

func (r *sqliteFriendshipRepo) GetByID(ctx context.Context, id string) (*models.Friendship, error) {
	query := `SELECT id, user_id, friend_id, status, created_at, updated_at
	          FROM friendships WHERE id = ?`

	var f models.Friendship
	err := r.db.QueryRowContext(ctx, query, id).Scan(
		&f.ID, &f.UserID, &f.FriendID, &f.Status, &f.CreatedAt, &f.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("%w: friendship %s", pkg.ErrNotFound, id)
	}
	if err != nil {
		return nil, fmt.Errorf("friendship get by id: %w", err)
	}
	return &f, nil
}

func (r *sqliteFriendshipRepo) GetDirected(ctx context.Context, userID, friendID string) (*models.Friendship, error) {
	query := `SELECT id, user_id, friend_id, status, created_at, updated_at
	          FROM friendships WHERE user_id = ? AND friend_id = ?`

	var f models.Friendship
	err := r.db.QueryRowContext(ctx, query, userID, friendID).Scan(
		&f.ID, &f.UserID, &f.FriendID, &f.Status, &f.CreatedAt, &f.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("%w: friendship %s -> %s", pkg.ErrNotFound, userID, friendID)
	}
	if err != nil {
		return nil, fmt.Errorf("friendship get directed: %w", err)
	}
	return &f, nil
}

// GetByPair returns the friendship between two users (direction-agnostic).
func (r *sqliteFriendshipRepo) GetByPair(ctx context.Context, userID, friendID string) (*models.Friendship, error) {
	query := `SELECT id, user_id, friend_id, status, created_at, updated_at
	          FROM friendships
	          WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)`

	var f models.Friendship
	err := r.db.QueryRowContext(ctx, query, userID, friendID, friendID, userID).Scan(
		&f.ID, &f.UserID, &f.FriendID, &f.Status, &f.CreatedAt, &f.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("%w: friendship between %s and %s", pkg.ErrNotFound, userID, friendID)
	}
	if err != nil {
		return nil, fmt.Errorf("friendship get by pair: %w", err)
	}
	return &f, nil
}

// ListFriends returns accepted friends with user info.
// UNION covers both directions (I sent + they accepted, they sent + I accepted).
// ListPresencePeerIDs answers "who is entitled to this user's presence without necessarily sharing
// a server with them" — accepted friends, plus anyone they hold a DM channel with.
//
// Presence is otherwise scoped to shared servers, which the hub can work out in memory. This is
// the part it cannot, so it is loaded once at connect rather than queried per idle flip.
// Soft-deleted users are excluded, matching ListFriends.
func (r *sqliteFriendshipRepo) ListPresencePeerIDs(ctx context.Context, userID string) ([]string, error) {
	query := `
		SELECT DISTINCT peer FROM (
			SELECT f.friend_id AS peer FROM friendships f
			JOIN users u ON u.id = f.friend_id
			WHERE f.user_id = ? AND f.status = 'accepted' AND u.deleted_at IS NULL
			UNION
			SELECT f.user_id AS peer FROM friendships f
			JOIN users u ON u.id = f.user_id
			WHERE f.friend_id = ? AND f.status = 'accepted' AND u.deleted_at IS NULL
			UNION
			SELECT d.user2_id AS peer FROM dm_channels d
			JOIN users u ON u.id = d.user2_id
			WHERE d.user1_id = ? AND u.deleted_at IS NULL
			UNION
			SELECT d.user1_id AS peer FROM dm_channels d
			JOIN users u ON u.id = d.user1_id
			WHERE d.user2_id = ? AND u.deleted_at IS NULL
		) WHERE peer != ?`

	rows, err := r.db.QueryContext(ctx, query, userID, userID, userID, userID, userID)
	if err != nil {
		return nil, fmt.Errorf("failed to list presence peers: %w", err)
	}
	defer rows.Close()

	peers := make([]string, 0)
	for rows.Next() {
		var peer string
		if err := rows.Scan(&peer); err != nil {
			return nil, fmt.Errorf("failed to scan presence peer: %w", err)
		}
		peers = append(peers, peer)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("error iterating presence peers: %w", err)
	}
	return peers, nil
}

func (r *sqliteFriendshipRepo) ListFriends(ctx context.Context, userID string) ([]models.FriendshipWithUser, error) {
	// Soft-deleted/tombstone users are excluded — friendship row stays in DB
	// (so a recovered user reappears in the list automatically), but they
	// must not show up in the active social graph.
	query := `
		SELECT f.id, f.status, f.created_at AS created_at,
		       u.id, u.username, COALESCE(u.display_name, ''), u.avatar_url, u.status, u.custom_status
		FROM friendships f
		JOIN users u ON u.id = f.friend_id
		WHERE f.user_id = ? AND f.status = 'accepted' AND u.deleted_at IS NULL

		UNION

		SELECT f.id, f.status, f.created_at AS created_at,
		       u.id, u.username, COALESCE(u.display_name, ''), u.avatar_url, u.status, u.custom_status
		FROM friendships f
		JOIN users u ON u.id = f.user_id
		WHERE f.friend_id = ? AND f.status = 'accepted' AND u.deleted_at IS NULL

		ORDER BY created_at DESC
	`

	rows, err := r.db.QueryContext(ctx, query, userID, userID)
	if err != nil {
		return nil, fmt.Errorf("friendship list friends: %w", err)
	}
	defer rows.Close()

	friends := []models.FriendshipWithUser{}
	for rows.Next() {
		var fw models.FriendshipWithUser
		var displayName string
		var avatarURL, customStatus sql.NullString

		if err := rows.Scan(
			&fw.ID, &fw.Status, &fw.CreatedAt,
			&fw.UserID, &fw.Username, &displayName, &avatarURL, &fw.UserStatus, &customStatus,
		); err != nil {
			return nil, fmt.Errorf("friendship list friends scan: %w", err)
		}

		if displayName != "" {
			fw.DisplayName = &displayName
		}
		if avatarURL.Valid {
			fw.AvatarURL = &avatarURL.String
		}
		if customStatus.Valid {
			fw.UserCustomStatus = &customStatus.String
		}

		friends = append(friends, fw)
	}

	return friends, rows.Err()
}

func (r *sqliteFriendshipRepo) ListIncoming(ctx context.Context, userID string) ([]models.FriendshipWithUser, error) {
	// Sender must be active — pending requests from deleted senders are hidden.
	query := `
		SELECT f.id, f.status, f.created_at,
		       u.id, u.username, COALESCE(u.display_name, ''), u.avatar_url, u.status, u.custom_status
		FROM friendships f
		JOIN users u ON u.id = f.user_id
		WHERE f.friend_id = ? AND f.status = 'pending' AND u.deleted_at IS NULL
		ORDER BY f.created_at DESC
	`

	return r.scanFriendshipList(ctx, query, userID)
}

func (r *sqliteFriendshipRepo) ListOutgoing(ctx context.Context, userID string) ([]models.FriendshipWithUser, error) {
	// Target must be active — outgoing requests to deleted targets are hidden.
	query := `
		SELECT f.id, f.status, f.created_at,
		       u.id, u.username, COALESCE(u.display_name, ''), u.avatar_url, u.status, u.custom_status
		FROM friendships f
		JOIN users u ON u.id = f.friend_id
		WHERE f.user_id = ? AND f.status = 'pending' AND u.deleted_at IS NULL
		ORDER BY f.created_at DESC
	`

	return r.scanFriendshipList(ctx, query, userID)
}

func (r *sqliteFriendshipRepo) UpdateStatus(ctx context.Context, id string, status models.FriendshipStatus) error {
	query := `UPDATE friendships SET status = ?, updated_at = ? WHERE id = ?`

	result, err := r.db.ExecContext(ctx, query, status, time.Now().UTC(), id)
	if err != nil {
		return fmt.Errorf("friendship update status: %w", err)
	}

	rows, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("friendship update status rows affected: %w", err)
	}
	if rows == 0 {
		return fmt.Errorf("%w: friendship %s", pkg.ErrNotFound, id)
	}

	return nil
}

func (r *sqliteFriendshipRepo) Delete(ctx context.Context, friendship *models.Friendship) error {
	return deleteFriendships(ctx, r.db, `id = ? AND status = ?`, friendship.ID, friendship.Status)
}

func (r *sqliteFriendshipRepo) DeleteAndDismiss(ctx context.Context, friendship *models.Friendship) error {
	return r.dismissWith(ctx, friendship.UserID, friendship.FriendID, `id = ? AND status = ?`, friendship.ID, friendship.Status)
}

// EndFriendship takes both directions: requests that crossed leave two rows.
func (r *sqliteFriendshipRepo) EndFriendship(ctx context.Context, userID, friendID string) error {
	return r.dismissWith(ctx, userID, friendID,
		`status = 'accepted' AND ((user_id = ?1 AND friend_id = ?2) OR (user_id = ?2 AND friend_id = ?1))`, userID, friendID)
}

// dismissWith deletes the rows and keeps the two out of each other's suggestions, both or neither.
func (r *sqliteFriendshipRepo) dismissWith(ctx context.Context, userID, otherID, where string, args ...any) error {
	db, ok := r.db.(*sql.DB)
	if !ok {
		return fmt.Errorf("deleting a friendship with a dismissal requires *sql.DB to start transaction")
	}
	return database.WithTx(ctx, db, func(tx *sql.Tx) error {
		if err := deleteFriendships(ctx, tx, where, args...); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO friend_suggestion_dismissals (user_id, dismissed_id) VALUES (?1, ?2), (?2, ?1)
			ON CONFLICT DO NOTHING`, userID, otherID); err != nil {
			return fmt.Errorf("friendship dismiss: %w", err)
		}
		return nil
	})
}

func deleteFriendships(ctx context.Context, db database.TxQuerier, where string, args ...any) error {
	result, err := db.ExecContext(ctx, `DELETE FROM friendships WHERE `+where, args...)
	if err != nil {
		return fmt.Errorf("friendship delete: %w", err)
	}

	rows, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("friendship delete rows affected: %w", err)
	}
	if rows == 0 {
		return fmt.Errorf("%w: friendship", pkg.ErrNotFound)
	}

	return nil
}

func (r *sqliteFriendshipRepo) ListBlocked(ctx context.Context, userID string) ([]models.FriendshipWithUser, error) {
	// Block row stays in DB — IsBlocked still returns true server-side — but the
	// blocked target isn't listed in the UI while they're deleted. They reappear
	// in the list if restored. Block enforcement (DM/friend/etc.) is unaffected.
	query := `
		SELECT f.id, f.status, f.created_at,
		       u.id, u.username, COALESCE(u.display_name, ''), u.avatar_url, u.status, u.custom_status
		FROM friendships f
		JOIN users u ON u.id = f.friend_id
		WHERE f.user_id = ? AND f.status = 'blocked' AND u.deleted_at IS NULL
		ORDER BY f.created_at DESC
	`

	return r.scanFriendshipList(ctx, query, userID)
}

// IsBlocked checks if either user has blocked the other (bidirectional).
// Used to prevent DM messages when a block exists in either direction.
func (r *sqliteFriendshipRepo) IsBlocked(ctx context.Context, userA, userB string) (bool, error) {
	query := `
		SELECT EXISTS(
			SELECT 1 FROM friendships
			WHERE status = 'blocked'
			  AND ((user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?))
		)`

	var exists bool
	err := r.db.QueryRowContext(ctx, query, userA, userB, userB, userA).Scan(&exists)
	if err != nil {
		return false, fmt.Errorf("friendship is blocked check: %w", err)
	}
	return exists, nil
}

// scanFriendshipList is a shared scan helper for ListIncoming, ListOutgoing, and ListBlocked.
func (r *sqliteFriendshipRepo) scanFriendshipList(ctx context.Context, query string, userID string) ([]models.FriendshipWithUser, error) {
	rows, err := r.db.QueryContext(ctx, query, userID)
	if err != nil {
		return nil, fmt.Errorf("friendship list: %w", err)
	}
	defer rows.Close()

	results := []models.FriendshipWithUser{}
	for rows.Next() {
		var fw models.FriendshipWithUser
		var displayName string
		var avatarURL, customStatus sql.NullString

		if err := rows.Scan(
			&fw.ID, &fw.Status, &fw.CreatedAt,
			&fw.UserID, &fw.Username, &displayName, &avatarURL, &fw.UserStatus, &customStatus,
		); err != nil {
			return nil, fmt.Errorf("friendship list scan: %w", err)
		}

		if displayName != "" {
			fw.DisplayName = &displayName
		}
		if avatarURL.Valid {
			fw.AvatarURL = &avatarURL.String
		}
		if customStatus.Valid {
			fw.UserCustomStatus = &customStatus.String
		}

		results = append(results, fw)
	}

	return results, rows.Err()
}
