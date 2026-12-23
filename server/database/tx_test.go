package database

import (
	"context"
	"database/sql"
	"path/filepath"
	"sync"
	"testing"
	"testing/fstest"
	"time"
)

func openNotes(t *testing.T) *sql.DB {
	t.Helper()
	db, err := New(filepath.Join(t.TempDir(), "tx.db"), fstest.MapFS{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Conn.Exec(`CREATE TABLE notes (text TEXT)`); err != nil {
		t.Fatal(err)
	}
	return db.Conn
}

func notes(t *testing.T, db TxQuerier) int {
	t.Helper()
	var n int
	if err := db.QueryRowContext(context.Background(), `SELECT COUNT(*) FROM notes`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// A repository built on a connection runs its work in a transaction of its own; one built on a caller's transaction
// joins it, so the caller's rollback takes the work back too.
func TestInTx_StartsATransactionOrJoinsTheCallers(t *testing.T) {
	ctx := context.Background()
	db := openNotes(t)
	insert := func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO notes (text) VALUES ('x')`)
		return err
	}

	if err := InTx(ctx, db, insert); err != nil {
		t.Fatal(err)
	}
	caller, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := InTx(ctx, caller, insert); err != nil {
		t.Fatal(err)
	}
	if err := caller.Rollback(); err != nil {
		t.Fatal(err)
	}

	if got := notes(t, db); got != 1 {
		t.Fatalf("%d notes, want 1: the own transaction committed, the joined one went with its caller", got)
	}
}

type notADatabase struct{ TxQuerier }

func TestInTx_RefusesWhatCannotHoldATransaction(t *testing.T) {
	if err := InTx(context.Background(), notADatabase{}, func(*sql.Tx) error { return nil }); err == nil {
		t.Fatal("ran without a transaction")
	}
	if err := InReadTx(context.Background(), notADatabase{}, func(*sql.Tx) error { return nil }); err == nil {
		t.Fatal("read without a transaction")
	}
}

// A deferred transaction that reads before it writes fails at once when another writer committed in between.
func TestWithTx_ReadingBeforeWritingSurvivesOtherWriters(t *testing.T) {
	ctx := context.Background()
	db := openNotes(t)

	var wg sync.WaitGroup
	errs := make(chan error, 200)
	for range 4 {
		wg.Go(func() {
			for range 50 {
				errs <- WithTx(ctx, db, func(tx *sql.Tx) error {
					var n int
					if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM notes`).Scan(&n); err != nil {
						return err
					}
					_, err := tx.ExecContext(ctx, `INSERT INTO notes (text) VALUES ('x')`)
					return err
				})
			}
		})
	}
	wg.Wait()
	close(errs)

	failed := 0
	var last error
	for err := range errs {
		if err != nil {
			failed++
			last = err
		}
	}
	if failed != 0 {
		t.Fatalf("%d of 200 transactions failed, last: %v", failed, last)
	}
}

// Readers must not queue behind a writer, and all their reads must see one state.
func TestInReadTx_ReadsOneSnapshotWhileAnotherTransactionWrites(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	db := openNotes(t)
	writer, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Rollback()
	if _, err := writer.ExecContext(ctx, `INSERT INTO notes (text) VALUES ('x')`); err != nil {
		t.Fatal(err)
	}

	err = InReadTx(ctx, db, func(tx *sql.Tx) error {
		before := notes(t, tx)
		if err := writer.Commit(); err != nil {
			return err
		}
		if after := notes(t, tx); before != 0 || after != 0 {
			t.Errorf("read %d then %d notes, want 0 both times", before, after)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := notes(t, db); got != 1 {
		t.Fatalf("%d notes after the read, want 1", got)
	}
}
