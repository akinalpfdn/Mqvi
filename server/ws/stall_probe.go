package ws

import (
	"strconv"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

const probeInterval = 30 * time.Second

type pingSample struct {
	tag  string
	sent time.Time
}

// WritePump alone schedules probes, after a successful heartbeat ack.
// ReadPump can complete one while the control frame write is returning.
// Neither probes nor pongs renew the application heartbeat deadline.
type transportProbe struct {
	next     time.Time
	sequence uint64
	pending  atomic.Pointer[pingSample]
}

func (c *Client) probeTransport(now time.Time) error {
	p := &c.probe
	if now.Before(p.next) {
		return nil
	}
	p.next = now.Add(probeInterval)
	p.sequence++
	sample := &pingSample{tag: strconv.FormatUint(p.sequence, 10), sent: now}
	stats := &c.hub.stalls
	missing := p.pending.Swap(sample) != nil
	stats.mu.Lock()
	stats.window.probes++
	if missing {
		stats.window.missingPongs++
	}
	stats.mu.Unlock()
	if err := c.writeMessage(websocket.PingMessage, []byte(sample.tag)); err != nil {
		p.pending.CompareAndSwap(sample, nil)
		stats.mu.Lock()
		stats.window.pingErrors++
		stats.mu.Unlock()
		return err
	}
	return nil
}

func (c *Client) observePong(tag string) error {
	p := &c.probe.pending
	sample := p.Load()
	if sample != nil && sample.tag == tag && p.CompareAndSwap(sample, nil) {
		elapsed := time.Since(sample.sent)
		stats := &c.hub.stalls
		stats.mu.Lock()
		stats.window.rtt.observe("ping", elapsed)
		stats.window.user(c, elapsed >= stallThreshold)
		stats.mu.Unlock()
	}
	return nil
}

func (c *Client) finishProbe() {
	if c.probe.pending.Swap(nil) != nil {
		stats := &c.hub.stalls
		stats.mu.Lock()
		stats.window.interrupted++
		stats.mu.Unlock()
	}
}
