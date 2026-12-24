package database

import (
	"context"
	"database/sql"
	"fmt"
)

// TxQuerier is satisfied by both *sql.DB and *sql.Tx,
// allowing repositories to work inside or outside transactions.
type TxQuerier interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// InTx runs fn in db's transaction when db is one, or in a new transaction on db: a repository built on a caller's
// transaction joins it, one built on the connection starts its own. Anything else is a wiring mistake.
func InTx(ctx context.Context, db TxQuerier, fn func(tx *sql.Tx) error) error {
	switch db := db.(type) {
	case *sql.Tx:
		return fn(db)
	case *sql.DB:
		return WithTx(ctx, db, fn)
	default:
		return fmt.Errorf("a transaction needs *sql.DB or *sql.Tx, got %T", db)
	}
}

// InReadTx runs fn in db's transaction when db is one, or in a new read-only transaction on db. Its reads see one
// snapshot (WAL fixes it at the first read), and it takes no write lock: _txlock applies to writing transactions only.
func InReadTx(ctx context.Context, db TxQuerier, fn func(tx *sql.Tx) error) error {
	switch db := db.(type) {
	case *sql.Tx:
		return fn(db)
	case *sql.DB:
		tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
		if err != nil {
			return fmt.Errorf("failed to begin read transaction: %w", err)
		}
		// Nothing was written: the rollback only ends the snapshot, and a failed one leaves nothing behind.
		defer func() { _ = tx.Rollback() }()
		return fn(tx)
	default:
		return fmt.Errorf("a transaction needs *sql.DB or *sql.Tx, got %T", db)
	}
}

// WithTx runs fn inside a transaction.
// Commits on success, rolls back on error or panic.
func WithTx(ctx context.Context, db *sql.DB, fn func(tx *sql.Tx) error) (err error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("failed to begin transaction: %w", err)
	}

	defer func() {
		if p := recover(); p != nil {
			_ = tx.Rollback()
			panic(p)
		}

		if err != nil {
			if rbErr := tx.Rollback(); rbErr != nil {
				err = fmt.Errorf("%w (rollback also failed: %v)", err, rbErr)
			}
			return
		}

		if commitErr := tx.Commit(); commitErr != nil {
			err = fmt.Errorf("failed to commit transaction: %w", commitErr)
		}
	}()

	err = fn(tx)
	return
}
