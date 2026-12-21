package ws

import (
	"context"
	"log"

	"github.com/akinalp/mqvi/models"
)

// Capture values, never a Client or a reference to the hub's mutable state.
type connectionLog struct {
	userID, status string
	connected      bool
	connections    int
}

// Hub.Run serializes all registrations and removals. A slow sink can cost
// diagnostic lines, but must never hold up the next connection or callback.
func (h *Hub) queueConnectionLog(entry connectionLog) {
	select {
	case h.connectionLogs <- entry:
	default:
		h.stalls.mu.Lock()
		h.stalls.window.logsDropped++
		h.stalls.mu.Unlock()
	}
}

func (h *Hub) writeConnectionLog(entry connectionLog) {
	switch {
	case entry.connected:
		log.Printf("[ws] client connected: user=%s status=%s (total connections for user: %d)",
			entry.userID, entry.status, entry.connections)
	case entry.connections > 0:
		log.Printf("[ws] client disconnected: user=%s (remaining: %d, aggregate=%s)",
			entry.userID, entry.connections, entry.status)
	default:
		log.Printf("[ws] user fully disconnected: %s", entry.userID)
		h.logEvent(models.LogLevelInfo, models.LogCategoryWS, &entry.userID,
			"user fully disconnected (all tabs closed)", nil)
	}
}

// RunConnectionLogs is the sole consumer. Hub producers can outlive this
// worker during shutdown, so leave the channel open and drain a fixed snapshot.
func (h *Hub) RunConnectionLogs(ctx context.Context) {
	for ctx.Err() == nil {
		select {
		case entry := <-h.connectionLogs:
			h.writeConnectionLog(entry)
		case <-ctx.Done():
		}
	}
	for range len(h.connectionLogs) {
		h.writeConnectionLog(<-h.connectionLogs)
	}
}
