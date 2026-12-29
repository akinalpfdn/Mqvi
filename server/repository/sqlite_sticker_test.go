package repository

import (
	"strings"
	"testing"

	"github.com/akinalp/mqvi/testutil/dbtest"
)

// The nightly sweep and every delete of a picture look for its messages: without the index that reads whole message tables.
func TestStickerUses_AreFoundByIndex(t *testing.T) {
	f := dbtest.New(t)
	for _, table := range []string{"messages", "dm_messages", "group_dm_messages", "sticker_saved", "sticker_outgoing", "reports"} {
		plan := strings.Join(queryPlan(t, f.DB, `SELECT f.id FROM sticker_files f WHERE NOT EXISTS (SELECT 1 FROM `+table+` x WHERE x.sticker_id = f.id)`), "\n")
		if !strings.Contains(plan, "SEARCH x USING") {
			t.Errorf("%s is scanned:\n%s", table, plan)
		}
	}
}
