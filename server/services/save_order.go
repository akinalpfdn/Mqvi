package services

import (
	"context"
	"sync"
	"time"
)

// saveTimeout bounds one save and its announcement, which others wait for.
const saveTimeout = 10 * time.Second

// saveOrder puts saves in line with their announcements, so that what everyone hears last is what was stored last.
// Anything that announces the same thing takes its turn too, and reads what it announces inside it.
type saveOrder struct{ mu sync.Mutex }

// begin waits for the turn; done ends it. The context outlives the request: a client that hangs up must not leave a
// change saved but never announced.
func (o *saveOrder) begin(ctx context.Context) (turn context.Context, done func()) {
	o.mu.Lock()
	turn, cancel := context.WithTimeout(context.WithoutCancel(ctx), saveTimeout)
	return turn, func() {
		cancel()
		o.mu.Unlock()
	}
}
