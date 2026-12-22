package ws

import (
	"testing"
	"time"

	"github.com/akinalp/mqvi/pkg/ratelimit"
)

func TestTimingRepliesPreserveCallBudget(t *testing.T) {
	h := NewHub()
	c := &Client{hub: h, eventLimiter: ratelimit.NewTokenBucket(1, 0), events: make(chan queuedEvent, 2)}
	c.delivery.platform = "web"
	now := time.Now()
	c.sampleFrame(queuedFrame{op: OpReady, at: now, data: []byte("{\"op\":\"ready\"}")}, now)
	for _, reply := range []any{nil, sampleReply(99), sampleReply(1), sampleReply(1)} {
		c.handleEvent(Event{Op: opTimingAck, Data: reply})
	}
	c.handleEvent(Event{Op: OpP2PCallAccept})
	c.handleEvent(Event{Op: OpTyping})
	if len(c.events) != 1 || (<-c.events).event.Op != OpP2PCallAccept {
		t.Fatal("timing replies consumed the call token or bypassed application limits")
	}
	m, _ := h.stalls.take().report(now, time.Now())
	if m["web_delivery_count"] != "1" {
		t.Fatal("expected exactly one matching reply")
	}
}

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
