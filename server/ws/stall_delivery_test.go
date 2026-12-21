package ws

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func sampleReply(id float64) map[string]any {
	return map[string]any{"id": id, "queue_ms": float64(0), "handler_ms": float64(1), "loop_ms": float64(0), "background": false, "failed": false}
}

func TestStallSampleOverWebSocket(t *testing.T) {
	h := NewHub()
	h.register = make(chan *Client, 1)
	h.unregister = make(chan *Client, 1)
	handler := &Handler{hub: h, tokenValidator: staleNameToken{}, userInfoProvider: renamedUser{}, urlSigner: plainSigner{}}
	server := httptest.NewServer(http.HandlerFunc(handler.HandleConnection))
	defer server.Close()
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"?token=test&ws_timing=ios", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := conn.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	var ready map[string]any
	if err := conn.ReadJSON(&ready); err != nil || ready["ws_sample"] != float64(1) || ready["op"] != OpReady {
		t.Fatalf("missing ready tag: %v", err)
	}
	c := <-h.register
	defer c.markClosed()
	for _, id := range []float64{2, 1, 1} {
		if err := conn.WriteJSON(Event{Op: opTimingAck, Data: sampleReply(id)}); err != nil {
			t.Fatal(err)
		}
	}
	if err := conn.WriteJSON(Event{Op: OpHeartbeat}); err != nil {
		t.Fatal(err)
	}
	var ack Event
	if err := conn.ReadJSON(&ack); err != nil || ack.Op != OpHeartbeatAck {
		t.Fatalf("heartbeat: %v", err)
	}
	fields, _ := h.stalls.take().report(time.Now(), time.Now())
	if fields["ios_delivery_count"] != "1" || fields["ios_sent"] != "1" {
		t.Fatalf("unexpected sample totals: %v", fields)
	}
}

func TestStallSampleLimitsAndPrivacy(t *testing.T) {
	now := time.Now()
	h := NewHub()
	c := &Client{hub: h, userID: "private-user"}
	frame := queuedFrame{op: OpReady, data: []byte("{\"op\":\"ready\",\"d\":\"private-message\"}"), at: now}
	c.delivery.platform = deliveryPlatform("private-platform")
	if string(c.sampleFrame(frame, now)) != string(frame.data) || c.delivery.pending.Load() != nil {
		t.Fatal("unknown platform enabled sampling")
	}
	c.delivery.platform = "windows"
	data := c.sampleFrame(frame, now)
	if !json.Valid(data) || strings.Contains(string(frame.data), "ws_sample") {
		t.Fatal("modified shared payload")
	}
	bad := sampleReply(1)
	bad["handler_ms"] = float64(-1)
	if c.observeDelivery(bad) {
		t.Fatal("accepted negative time")
	}
	if string(c.sampleFrame(frame, now.Add(sampleInterval))) != string(frame.data) {
		t.Fatal("overlapping samples")
	}
	c.sampleFrame(frame, now.Add(sampleTimeout))
	reply := sampleReply(2)
	reply["reconnect"] = "private-reason"
	if c.observeDelivery(sampleReply(1)) || !c.observeDelivery(reply) {
		t.Fatal("stale reply consumed the new sample")
	}
	c.sampleFrame(frame, now.Add(2*sampleTimeout))
	c.finishDelivery()
	fields, _ := h.stalls.take().report(now, now)
	b, err := json.Marshal(fields)
	if err != nil || strings.Contains(string(b), "private-") || fields["windows_missing"] != "1" || fields["windows_interrupted"] != "1" {
		t.Fatalf("privacy or accounting failure: %s", b)
	}
}

func TestBackgroundReconnectDoesNotWarn(t *testing.T) {
	h := NewHub()
	c := &Client{hub: h}
	c.delivery.platform = "android"
	now := time.Now()
	c.sampleFrame(queuedFrame{op: OpReady, data: []byte("{\"op\":\"ready\"}"), at: now}, now)
	d := sampleReply(1)
	d["background"], d["reconnect"], d["reconnect_ms"] = true, "abnormal", float64(60000)
	if !c.observeDelivery(d) {
		t.Fatal("sample rejected")
	}
	fields, warn := h.stalls.take().report(now, time.Now())
	if warn || fields["android_background_reconnect_max_ms"] != "60000" || fields["android_reconnect_count"] != "" {
		t.Fatalf("unexpected alert: %v", fields)
	}
}

func TestStallUnconfirmedDeliveryAcrossWindows(t *testing.T) {
	h := NewHub()
	start := time.Now()
	// Two sockets of one user and a second user. Only the longest wait
	// supplies the operation and timestamp, even across a report boundary.
	var clients []*Client
	for _, id := range []string{"private-a", "private-a", "private-b"} {
		c := &Client{hub: h, userID: id}
		c.delivery.platform = "ios"
		c.sampleFrame(queuedFrame{at: start, op: OpReady, data: []byte("{\"op\":\"ready\"}")}, start)
		if !c.observeDelivery(sampleReply(1)) {
			t.Fatal("missing ready")
		}
		clients = append(clients, c)
	}
	at := start.Add(sampleInterval)
	for i, c := range clients {
		op := OpReady
		if i == 1 {
			op = OpMessageCreate
		}
		c.sampleFrame(queuedFrame{at: at, op: op, data: []byte("{\"op\":\"test\"}")}, at)
	}
	h.stalls.take()
	for i, c := range clients {
		now := at.Add(sampleTimeout)
		if i == 1 {
			now = now.Add(time.Second)
		}
		c.sampleFrame(queuedFrame{at: now, op: OpHeartbeatAck, data: []byte("{\"op\":\"heartbeat_ack\"}")}, now)
		if c.observeDelivery(sampleReply(2)) {
			t.Fatal("late ack accepted")
		}
	}
	m, warn := h.stalls.take().report(at, at.Add(time.Minute))
	if !warn || m["unconfirmed_timeout"] != "true" || m["ios_missing"] != "3" || m["ios_missing_users"] != "2" ||
		m["ios_missing_peak_start_utc"] != at.UTC().Format(time.RFC3339Nano) || m["ios_missing_max_wait_ms"] != "31000" ||
		m["ios_missing_peak_op"] != OpMessageCreate || m["ios_delivery_stalls"] != "" {
		t.Fatalf("timeout evidence missing or mixed with confirmed stalls: %v", m)
	}
}

func TestStallInterruptedSampleIsDistinct(t *testing.T) {
	for _, age := range []time.Duration{time.Second, time.Minute} {
		h := NewHub()
		c := &Client{hub: h, userID: "private"}
		c.delivery.platform = "web"
		start := time.Now().Add(-age)
		c.sampleFrame(queuedFrame{at: start, op: OpReady, data: []byte("{\"op\":\"ready\"}")}, start)
		c.finishDelivery()
		c.finishDelivery()
		m, warn := h.stalls.take().report(start, time.Now())
		if warn != (age >= sampleTimeout) || m["web_interrupted"] != "1" || m["web_interrupted_users"] != "1" || m["web_interrupted_peak_op"] != OpReady || m["web_missing"] != "0" {
			t.Fatalf("interrupted delivery misclassified: %v", m)
		}
	}
}
