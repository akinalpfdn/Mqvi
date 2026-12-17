package ws

import (
	"testing"

	"github.com/akinalp/mqvi/pkg/ratelimit"
)

// B3 regression: heartbeat must never be throttled (throttling it would trip the
// pong-wait deadline and force false disconnects).
func TestClient_AllowEvent_HeartbeatExempt(t *testing.T) {
	c := &Client{
		eventLimiter: ratelimit.NewTokenBucket(1, 0), // 1 token, no refill
	}

	// Drain the general bucket.
	if !c.allowEvent(OpTyping) {
		t.Fatal("first general event should be allowed")
	}
	if c.allowEvent(OpTyping) {
		t.Fatal("second general event should be throttled (bucket drained)")
	}

	// Heartbeat is exempt even with the general bucket empty.
	for i := 0; i < 5; i++ {
		if !c.allowEvent(OpHeartbeat) {
			t.Fatal("heartbeat must never be throttled")
		}
	}
}

// A nil limiter (defensive: e.g. a Client built without wiring) must allow everything
// rather than panic — allowEvent is on the hot read path.
func TestClient_AllowEvent_NilLimiterAllows(t *testing.T) {
	c := &Client{}
	if !c.allowEvent(OpTyping) || !c.allowEvent(OpHeartbeat) {
		t.Fatal("nil limiters should allow all events")
	}
}
