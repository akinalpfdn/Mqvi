package repository

import (
	"context"
	"database/sql"
	"strings"
	"testing"

	"github.com/akinalp/mqvi/testutil/dbtest"
)

// queryPlan returns the steps SQLite takes for a statement, with every parameter bound to the same value.
func queryPlan(t *testing.T, db *sql.DB, query string) []string {
	t.Helper()
	args := make([]any, strings.Count(query, "?"))
	for i := range args {
		args[i] = "x"
	}
	rows, err := db.QueryContext(context.Background(), "EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		t.Fatalf("explain: %v", err)
	}
	defer rows.Close()

	var plan []string
	for rows.Next() {
		var id, parent, notUsed int
		var detail string
		if err := rows.Scan(&id, &parent, &notUsed, &detail); err != nil {
			t.Fatalf("scan plan: %v", err)
		}
		plan = append(plan, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read plan: %v", err)
	}
	return plan
}

func stepsWith(plan []string, part string) int {
	n := 0
	for _, step := range plan {
		if strings.Contains(step, part) {
			n++
		}
	}
	return n
}

const (
	upToWatermark    = "idx_dm_messages_channel (dm_channel_id=? AND created_at<?)"
	afterWatermark   = "idx_dm_messages_channel (dm_channel_id=? AND created_at>?)"
	wholeMessageScan = "SCAN m"
)

// The list is read on every connect. Bounded by the channel alone, any of its three looks at the messages would walk
// whole conversations each time.
func TestListChannels_BoundsMessagesByTheWatermarks(t *testing.T) {
	plan := queryPlan(t, dbtest.New(t).DB, listChannelsQuery())

	if n := stepsWith(plan, upToWatermark); n != 2 {
		t.Errorf("%d of the 2 tick positions are bounded by their watermark", n)
	}
	if n := stepsWith(plan, afterWatermark); n != 1 {
		t.Errorf("the unread count is not bounded by the read watermark")
	}
	if stepsWith(plan, wholeMessageScan) != 0 {
		t.Errorf("walks every message there is")
	}
	if t.Failed() {
		t.Logf("plan:\n%s", strings.Join(plan, "\n"))
	}
}

// Counted for every DM that arrives, for the badge of its notification.
func TestCountUnread_BoundsMessagesByTheWatermark(t *testing.T) {
	plan := queryPlan(t, dbtest.New(t).DB, countUnreadQuery)

	if stepsWith(plan, afterWatermark) != 1 || stepsWith(plan, wholeMessageScan) != 0 {
		t.Errorf("the unread count is not bounded by the read watermark, plan:\n%s", strings.Join(plan, "\n"))
	}
}
