package ws

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

func TestStallArchiveSQLite(t *testing.T) {
	db := dbtest.New(t).DB
	h := NewHub()
	h.stalls.handled(nil, OpVoiceJoin, 0, 3*time.Second)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	h.RunStallReports(ctx, repository.NewSQLiteAppLogRepo(db))
	entries, n, err := repository.NewSQLiteAppLogRepo(db).List(t.Context(), models.AppLogFilter{Category: string(models.LogCategoryWS), Search: "WebSocket timings"})
	if err != nil || n != 1 || len(entries) != 1 || entries[0].Level != models.LogLevelWarn {
		t.Fatalf("admin log lookup: %d entries, err=%v", n, err)
	}
	var fields map[string]string
	if err := json.Unmarshal([]byte(entries[0].Metadata), &fields); err != nil || fields["handler_peak_op"] != OpVoiceJoin || fields["partial"] != "true" {
		t.Fatalf("lost metadata: %v", err)
	}
}
