package ws

import (
	"context"
	"encoding/json"
	"log"
	"time"

	"github.com/akinalp/mqvi/models"
)

type timingArchive interface {
	Insert(context.Context, *models.AppLog) error
}

// One entry per five minutes, including quiet intervals so missing coverage
// is detectable. This worker owns all I/O and does not compete for space in
// the normal best-effort log queue. The journal mirrors each window once.
func (h *Hub) RunStallReports(ctx context.Context, archive timingArchive) {
	const backlogLimit = 12
	backlog := make([]models.AppLog, 0, backlogLimit)
	drain := func(parent context.Context) {
		if len(backlog) == 0 {
			return
		}
		writeCtx, cancel := context.WithTimeout(parent, 2*time.Second)
		defer cancel()
		for len(backlog) > 0 {
			if err := archive.Insert(writeCtx, &backlog[0]); err != nil {
				log.Printf("[ws] timing archive failed (%d pending): %v", len(backlog), err)
				return
			}
			backlog = backlog[1:]
		}
	}
	start := time.Now()
	resources := newResourceWindow(start)
	flush := func(partial bool) {
		w := h.stalls.take()
		end := time.Now()
		if partial && w == (stallWindow{}) {
			return
		}
		fields, warn := w.report(start, end)
		start = end
		resources.report(fields, end)
		if partial {
			fields["partial"] = "true"
		}
		data, err := json.Marshal(fields)
		if err != nil {
			log.Printf("[ws] timing report failed: %v", err)
			return
		}
		log.Printf("[ws] timings %s", data)
		level := models.LogLevelInfo
		if warn {
			level = models.LogLevelWarn
		}
		if len(backlog) == backlogLimit {
			log.Printf("[ws] timing archive backlog full, oldest window retained only in journal")
			backlog = backlog[1:]
		}
		backlog = append(backlog, models.AppLog{Level: level, Category: models.LogCategoryWS, Message: "WebSocket timings", Metadata: string(data)})
	}
	ticker := time.NewTicker(reportInterval)
	defer ticker.Stop()
	samples := time.NewTicker(5 * time.Second)
	defer samples.Stop()
	retry := time.NewTicker(time.Minute)
	defer retry.Stop()
	for {
		select {
		case <-samples.C:
			resources.sample(time.Now())
		case <-ticker.C:
			flush(false)
			drain(ctx)
		case <-retry.C:
			drain(ctx)
		case <-ctx.Done():
			flush(true)
			// The database remains open until main has waited for this worker.
			drain(context.WithoutCancel(ctx))
			return
		}
	}
}
