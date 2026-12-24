package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

// Change kinds in a change log.
const (
	changeCreate   = "create"
	changeEdit     = "edit"
	changeDelete   = "delete"
	changeReaction = "reaction"
	changePin      = "pin"
)

// changeLog is one conversation kind's change log (design 009): every change of its messages, by sequence. Rows are
// written in the transaction of the change they record; SQLite has one writer, so the sequence order is the commit order.
type changeLog struct {
	table        string
	conversation string
	messages     string
}

var (
	channelChangeLog = changeLog{table: "message_changes", conversation: "channel_id", messages: "messages"}
	dmChangeLog      = changeLog{table: "dm_message_changes", conversation: "dm_channel_id", messages: "dm_messages"}
)

// record appends a change of one message, reading its conversation from the message row: call it before a delete.
// ErrNotFound when the message does not exist.
func (l changeLog) record(ctx context.Context, tx *sql.Tx, messageID, kind string) (models.ChangePosition, error) {
	var position models.ChangePosition
	var conversationID string
	err := tx.QueryRowContext(ctx,
		`INSERT INTO `+l.table+` (`+l.conversation+`, message_id, kind)
		 SELECT `+l.conversation+`, id, ? FROM `+l.messages+` WHERE id = ?
		 RETURNING seq, `+l.conversation, kind, messageID).Scan(&position.ChangeSeq, &conversationID)
	if errors.Is(err, sql.ErrNoRows) {
		return position, fmt.Errorf("%w: message %s", pkg.ErrNotFound, messageID)
	}
	if err != nil {
		return position, fmt.Errorf("record a %s in %s: %w", kind, l.table, err)
	}
	position.PrevSeq, err = l.before(ctx, tx, conversationID, position.ChangeSeq)
	return position, err
}

// before is the conversation's change before a sequence. With no earlier row, one may have been pruned: a client behind
// the prune has to ask.
func (l changeLog) before(ctx context.Context, db database.TxQuerier, conversationID string, seq int64) (*int64, error) {
	var previous int64
	err := db.QueryRowContext(ctx,
		`SELECT COALESCE((SELECT MAX(seq) FROM `+l.table+` WHERE `+l.conversation+` = ? AND seq < ?),
		                 (SELECT through_seq FROM message_change_pruned WHERE log = ?), 0)`,
		conversationID, seq, l.table).Scan(&previous)
	if err != nil {
		return nil, fmt.Errorf("read the change before %d in %s: %w", seq, l.table, err)
	}
	return &previous, nil
}

// createPosition finds where a message's create was recorded. Zero when the row was pruned or is older than the log.
func (l changeLog) createPosition(ctx context.Context, db database.TxQuerier, conversationID, messageID string) (models.ChangePosition, error) {
	var position models.ChangePosition
	// Newest first: a send is repeated soon after the first try.
	err := db.QueryRowContext(ctx,
		`SELECT seq FROM `+l.table+` WHERE `+l.conversation+` = ? AND message_id = ? AND kind = ? ORDER BY seq DESC LIMIT 1`,
		conversationID, messageID, changeCreate).Scan(&position.ChangeSeq)
	if errors.Is(err, sql.ErrNoRows) {
		return position, nil
	}
	if err != nil {
		return position, fmt.Errorf("find the create of %s in %s: %w", messageID, l.table, err)
	}
	position.PrevSeq, err = l.before(ctx, db, conversationID, position.ChangeSeq)
	return position, err
}

// recordWhere appends a change for every message the condition selects, for writes that touch many messages at once.
// Call it before the write, while the rows the condition reads still exist.
func (l changeLog) recordWhere(ctx context.Context, tx *sql.Tx, kind, where string, args ...any) error {
	_, err := tx.ExecContext(ctx,
		`INSERT INTO `+l.table+` (`+l.conversation+`, message_id, kind)
		 SELECT `+l.conversation+`, id, ? FROM `+l.messages+` WHERE `+where, append([]any{kind}, args...)...)
	if err != nil {
		return fmt.Errorf("record %ss in %s: %w", kind, l.table, err)
	}
	return nil
}

// conversationsChangedSince lists the conversations changed after a sequence, each with its newest change. Inside a
// writing transaction, asked after the head it started at, that is what the transaction itself changed.
func (l changeLog) conversationsChangedSince(ctx context.Context, tx *sql.Tx, seq int64) ([]models.ConversationChange, error) {
	// The unary plus keeps the planner on the sequence range: grouping by the bare column walks the whole index.
	rows, err := tx.QueryContext(ctx,
		`SELECT `+l.conversation+`, MAX(seq) FROM `+l.table+` WHERE seq > ? GROUP BY +`+l.conversation, seq)
	if err != nil {
		return nil, fmt.Errorf("list the conversations changed in %s: %w", l.table, err)
	}
	defer rows.Close()
	var changed []models.ConversationChange
	for rows.Next() {
		var change models.ConversationChange
		if err := rows.Scan(&change.ConversationID, &change.ChangeSeq); err != nil {
			return nil, fmt.Errorf("scan a conversation changed in %s: %w", l.table, err)
		}
		changed = append(changed, change)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list the conversations changed in %s: %w", l.table, err)
	}
	return changed, nil
}

// logHeads are the heads of both logs before a bulk write.
type logHeads struct{ channel, dm int64 }

func readLogHeads(ctx context.Context, tx *sql.Tx) (heads logHeads, err error) {
	if heads.channel, err = channelChangeLog.head(ctx, tx); err != nil {
		return heads, err
	}
	heads.dm, err = dmChangeLog.head(ctx, tx)
	return heads, err
}

// changedSince lists the conversations of both kinds changed after the heads.
func (h logHeads) changedSince(ctx context.Context, tx *sql.Tx) (changed models.ChangedConversations, err error) {
	if changed.Channels, err = channelChangeLog.conversationsChangedSince(ctx, tx, h.channel); err != nil {
		return changed, err
	}
	changed.DMs, err = dmChangeLog.conversationsChangedSince(ctx, tx, h.dm)
	return changed, err
}

// head is the log's newest sequence, counting what was pruned: a position no conversation of the log has changed after.
// It is the log's, not a conversation's: a quiet conversation's own newest row falls behind the prune, and a client
// holding it would be told it missed something.
func (l changeLog) head(ctx context.Context, db database.TxQuerier) (int64, error) {
	var seq int64
	err := db.QueryRowContext(ctx,
		`SELECT MAX(COALESCE((SELECT MAX(seq) FROM `+l.table+`), 0),
		            COALESCE((SELECT through_seq FROM message_change_pruned WHERE log = ?), 0))`, l.table).Scan(&seq)
	if err != nil {
		return 0, fmt.Errorf("read the head of %s: %w", l.table, err)
	}
	return seq, nil
}

// changeRows is what a stretch of a log says, each message once, in the order they first changed.
type changeRows struct {
	created     []string
	edited      []string // edited, reacted to or pinned
	deleted     []string
	pinsChanged bool
	seq         int64
	hasMore     bool
	complete    bool
}

// since reads up to limit rows of a conversation after a sequence. A message deleted in the stretch is only deleted, one
// created in it only created. Without creates the answer is the older contract: edits and deletes alone. With nothing
// left to read, the sequence reached is the log's head as read before the rows: every row at or below it was committed
// then, so none of this conversation's was skipped. All of it is read from one snapshot: a prune between the reads would
// take rows out of an answer already called complete.
func (l changeLog) since(ctx context.Context, db database.TxQuerier, conversationID string, after int64, limit int, creates bool) (read changeRows, err error) {
	err = database.InReadTx(ctx, db, func(tx *sql.Tx) error {
		read, err = l.sinceIn(ctx, tx, conversationID, after, limit, creates)
		return err
	})
	return read, err
}

func (l changeLog) sinceIn(ctx context.Context, tx *sql.Tx, conversationID string, after int64, limit int, creates bool) (changeRows, error) {
	read := changeRows{seq: after, created: []string{}, edited: []string{}, deleted: []string{}}
	head, err := l.head(ctx, tx)
	if err != nil {
		return read, err
	}
	if after > head {
		// A position this log never gave out: the database was restored from an older copy.
		read.seq = head
		return read, nil
	}
	pruned, err := l.prunedThrough(ctx, tx)
	if err != nil {
		return read, err
	}
	read.complete = after >= pruned

	kindFilter := ""
	if !creates {
		kindFilter = ` AND kind IN ('` + changeEdit + `', '` + changeDelete + `')`
	}
	rows, err := tx.QueryContext(ctx,
		`SELECT seq, message_id, kind FROM `+l.table+`
		 WHERE `+l.conversation+` = ? AND seq > ?`+kindFilter+` ORDER BY seq LIMIT ?`, conversationID, after, limit+1)
	if err != nil {
		return read, fmt.Errorf("read the changes of %s: %w", conversationID, err)
	}
	defer rows.Close()
	kinds := map[string]string{}
	var order []string
	// Pages are counted in log rows, as the query is: a message changed many times takes many rows.
	for taken := 0; rows.Next(); taken++ {
		if taken == limit {
			read.hasMore = true
			break
		}
		var seq int64
		var id, kind string
		if err := rows.Scan(&seq, &id, &kind); err != nil {
			return read, fmt.Errorf("scan a change of %s: %w", conversationID, err)
		}
		held, seen := kinds[id]
		if !seen {
			order = append(order, id)
		}
		if !seen || kind == changeDelete {
			held = kind
		}
		kinds[id] = held
		read.pinsChanged = read.pinsChanged || kind == changePin
		read.seq = seq
	}
	if err := rows.Err(); err != nil {
		return read, fmt.Errorf("read the changes of %s: %w", conversationID, err)
	}
	if !read.hasMore {
		read.seq = max(read.seq, head)
	}
	for _, id := range order {
		switch kinds[id] {
		case changeDelete:
			read.deleted = append(read.deleted, id)
		case changeCreate:
			read.created = append(read.created, id)
		default:
			read.edited = append(read.edited, id)
		}
	}
	return read, nil
}

// prunedThrough is the highest sequence this log has pruned.
func (l changeLog) prunedThrough(ctx context.Context, db database.TxQuerier) (int64, error) {
	var seq int64
	err := db.QueryRowContext(ctx, `SELECT through_seq FROM message_change_pruned WHERE log = ?`, l.table).Scan(&seq)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("read what %s pruned: %w", l.table, err)
	}
	return seq, nil
}

// prune deletes the rows older than `before` and remembers the highest sequence it deleted. `at` is CURRENT_TIMESTAMP
// text, so the cut-off is bound in the same layout: compared as text, any other layout orders wrongly.
func (l changeLog) prune(ctx context.Context, tx *sql.Tx, before time.Time) (int64, error) {
	cutoff := before.UTC().Format(time.DateTime)
	var highest sql.NullInt64
	if err := tx.QueryRowContext(ctx, `SELECT MAX(seq) FROM `+l.table+` WHERE at < ?`, cutoff).Scan(&highest); err != nil {
		return 0, fmt.Errorf("find what %s prunes: %w", l.table, err)
	}
	if !highest.Valid {
		return 0, nil
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM `+l.table+` WHERE seq <= ?`, highest.Int64)
	if err != nil {
		return 0, fmt.Errorf("prune %s: %w", l.table, err)
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO message_change_pruned (log, through_seq) VALUES (?, ?)
		 ON CONFLICT(log) DO UPDATE SET through_seq = MAX(through_seq, excluded.through_seq)`,
		l.table, highest.Int64); err != nil {
		return 0, fmt.Errorf("remember what %s pruned: %w", l.table, err)
	}
	return result.RowsAffected()
}

// ChangeLogPruner drops change log rows past their retention (design 009).
type ChangeLogPruner interface {
	PruneChanges(ctx context.Context, before time.Time) (int64, error)
}

type sqliteChangeLogPruner struct {
	db *sql.DB
}

func NewSQLiteChangeLogPruner(db *sql.DB) ChangeLogPruner {
	return &sqliteChangeLogPruner{db: db}
}

// PruneChanges prunes both logs in one transaction.
func (p *sqliteChangeLogPruner) PruneChanges(ctx context.Context, before time.Time) (int64, error) {
	var pruned int64
	err := database.WithTx(ctx, p.db, func(tx *sql.Tx) error {
		for _, log := range []changeLog{channelChangeLog, dmChangeLog} {
			n, err := log.prune(ctx, tx, before)
			if err != nil {
				return err
			}
			pruned += n
		}
		return nil
	})
	return pruned, err
}

// idArgs turns ids into query arguments.
func idArgs(ids []string) []any {
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	return args
}
