package repository

import (
	"context"
	"database/sql"
	"fmt"
	"strings"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
)

type sqliteReactionRepo struct {
	db database.TxQuerier
}

func NewSQLiteReactionRepo(db database.TxQuerier) ReactionRepository {
	return &sqliteReactionRepo{db: db}
}

// Toggle adds or removes a reaction and records the change, in one transaction: the reactions it returns are the
// message's at that change. ErrNotFound when the message was deleted.
func (r *sqliteReactionRepo) Toggle(ctx context.Context, messageID, userID, emoji string) (*models.ReactionChange, error) {
	return toggleReaction(ctx, r.db, channelReactions, messageID, userID, emoji)
}

// reactionTable names where a conversation kind keeps its reactions.
type reactionTable struct {
	table     string
	messageID string
	log       changeLog
}

var (
	channelReactions = reactionTable{table: "reactions", messageID: "message_id", log: channelChangeLog}
	dmReactions      = reactionTable{table: "dm_reactions", messageID: "dm_message_id", log: dmChangeLog}
)

func toggleReaction(ctx context.Context, db database.TxQuerier, t reactionTable, messageID, userID, emoji string) (*models.ReactionChange, error) {
	change := &models.ReactionChange{}
	err := database.InTx(ctx, db, func(tx *sql.Tx) error {
		var err error
		// First: a deleted message is reported as such instead of failing the insert's foreign key.
		if change.ChangePosition, err = t.log.record(ctx, tx, messageID, changeReaction); err != nil {
			return err
		}
		result, err := tx.ExecContext(ctx,
			`INSERT OR IGNORE INTO `+t.table+` (id, `+t.messageID+`, user_id, emoji)
			 VALUES (lower(hex(randomblob(8))), ?, ?, ?)`, messageID, userID, emoji)
		if err != nil {
			return fmt.Errorf("toggle reaction insert: %w", err)
		}
		inserted, err := result.RowsAffected()
		if err != nil {
			return fmt.Errorf("toggle reaction rows affected: %w", err)
		}
		change.Added = inserted > 0
		if !change.Added {
			if _, err := tx.ExecContext(ctx,
				`DELETE FROM `+t.table+` WHERE `+t.messageID+` = ? AND user_id = ? AND emoji = ?`,
				messageID, userID, emoji); err != nil {
				return fmt.Errorf("toggle reaction delete: %w", err)
			}
		}
		change.Reactions, err = reactionGroups(ctx, tx, t, messageID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return change, nil
}

// reactionGroups reads one message's reactions, oldest emoji first; never nil.
func reactionGroups(ctx context.Context, db database.TxQuerier, t reactionTable, messageID string) ([]models.ReactionGroup, error) {
	rows, err := db.QueryContext(ctx,
		`SELECT emoji, COUNT(*) as count, GROUP_CONCAT(user_id) as users
		 FROM `+t.table+`
		 WHERE `+t.messageID+` = ?
		 GROUP BY emoji
		 ORDER BY MIN(created_at) ASC`, messageID)
	if err != nil {
		return nil, fmt.Errorf("get reactions by message: %w", err)
	}
	defer rows.Close()

	return scanReactionGroups(rows)
}

// GetByMessageIDs batch-loads reactions for multiple messages (avoids N+1).
// Messages without reactions won't have a key in the returned map.
func (r *sqliteReactionRepo) GetByMessageIDs(ctx context.Context, messageIDs []string) (map[string][]models.ReactionGroup, error) {
	if len(messageIDs) == 0 {
		return make(map[string][]models.ReactionGroup), nil
	}

	placeholders := make([]string, len(messageIDs))
	args := make([]any, len(messageIDs))
	for i, id := range messageIDs {
		placeholders[i] = "?"
		args[i] = id
	}

	query := fmt.Sprintf(`
		SELECT message_id, emoji, COUNT(*) as count, GROUP_CONCAT(user_id) as users
		FROM reactions
		WHERE message_id IN (%s)
		GROUP BY message_id, emoji
		ORDER BY message_id, MIN(created_at) ASC`,
		strings.Join(placeholders, ","))

	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("get reactions by message ids: %w", err)
	}
	defer rows.Close()

	result := make(map[string][]models.ReactionGroup)
	for rows.Next() {
		var messageID, emoji, usersStr string
		var count int
		if err := rows.Scan(&messageID, &emoji, &count, &usersStr); err != nil {
			return nil, fmt.Errorf("scan reaction group: %w", err)
		}

		users := strings.Split(usersStr, ",")
		result[messageID] = append(result[messageID], models.ReactionGroup{
			Emoji: emoji,
			Count: count,
			Users: users,
		})
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate reaction rows: %w", err)
	}

	return result, nil
}

func scanReactionGroups(rows *sql.Rows) ([]models.ReactionGroup, error) {
	var groups []models.ReactionGroup
	for rows.Next() {
		var emoji, usersStr string
		var count int
		if err := rows.Scan(&emoji, &count, &usersStr); err != nil {
			return nil, fmt.Errorf("scan reaction group: %w", err)
		}

		users := strings.Split(usersStr, ",")
		groups = append(groups, models.ReactionGroup{
			Emoji: emoji,
			Count: count,
			Users: users,
		})
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate reaction rows: %w", err)
	}

	if groups == nil {
		groups = []models.ReactionGroup{}
	}

	return groups, nil
}
