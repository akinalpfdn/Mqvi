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
