package ws

import (
	"context"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

// Use the serialized admin record as the only evidence, including after
// rotating the window. Verify each scenario has a distinct signature.
func TestStallDiagnosis(t *testing.T) {
	for _, scenario := range []string{"in_queue", "handler", "hub_wait", "out_queue", "write", "rtt", "ios_queue", "ios_handler", "ios_loop", "ios_background", "ios_reconnect", "healthy"} {
		t.Run(scenario, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				h := NewHub()
				c := &Client{hub: h, userID: "private-user"}
				c.delivery.platform = "ios"
				delay := func(stage string) time.Duration {
					if scenario == stage {
						return 3 * time.Second
					}
					return 0
				}
				h.stalls.handled(c, OpVoiceJoin, delay("in_queue"), delay("handler"))
				h.stalls.dispatched(time.Now().Add(-delay("hub_wait")), OpMessageCreate, delay("hub_wait"))
				h.stalls.wrote(c, OpMessageCreate, delay("out_queue"), delay("write"), false)
				c.probe.pending.Store(&pingSample{tag: "1", sent: time.Now().Add(-delay("rtt"))})
				if err := c.observePong("1"); err != nil {
					t.Fatal(err)
				}
				frame := queuedFrame{at: time.Now(), op: OpReady, data: []byte("{\"op\":\"ready\"}")}
				c.sampleFrame(frame, time.Now())
				d := sampleReply(1)
				if scenario == "ios_reconnect" {
					d["reconnect"] = "heartbeat"
					d["reconnect_ms"] = float64(3000)
				}
				if !c.observeDelivery(d) {
					t.Fatal("ready sample rejected")
				}
				time.Sleep(sampleInterval)
				frame.op = OpMessageCreate
				frame.at = time.Now()
				frame.data = []byte("{\"op\":\"message_create\"}")
				c.sampleFrame(frame, time.Now())
				d = sampleReply(2)
				for _, stage := range []string{"queue", "handler", "loop", "background"} {
					if scenario == "ios_"+stage {
						time.Sleep(delay(scenario))
						if stage == "background" {
							d["background"] = true
						} else {
							d[stage+"_ms"] = float64(3000)
						}
					}
				}
				if !c.observeDelivery(d) {
					t.Fatal("event sample rejected")
				}
				logger := &stallLogger{t: t}
				ctx, cancel := context.WithCancel(t.Context())
				cancel()
				h.RunStallReports(ctx, logger)
				if len(logger.reports) != 1 {
					t.Fatal("missing report")
				}
				m := logger.reports[0]
				var found []string
				for _, stage := range []string{"in_queue", "handler", "hub_wait", "out_queue", "write", "rtt", "ios_queue", "ios_handler", "ios_loop", "ios_reconnect"} {
					if m[stage+"_stalls"] == "1" {
						found = append(found, stage)
					}
				}
				if m["ios_background_max_ms"] == "3000" {
					found = append(found, "ios_background")
				}
				if len(found) == 0 && m["level"] == "info" {
					found = append(found, "healthy")
				}
				if strings.Join(found, ",") != scenario {
					t.Fatalf("detected %v from %v", found, m)
				}
				if scenario == "ios_background" && m["level"] != "info" {
					t.Fatal("suspension counted as foreground stall")
				}
				if scenario == "ios_reconnect" && m["ios_reconnect_heartbeat"] != "1" {
					t.Fatal("reconnect cause missing")
				}
				if scenario == "ios_handler" && (m["ios_delivery_peak_op"] != OpMessageCreate || m["ios_peak_handler_ms"] != "3000") {
					t.Fatal("lost corresponding delivery")
				}
			})
		})
	}
}

func TestStallBreadthAndQuantiles(t *testing.T) {
	var s stallStats
	a, b := &Client{userID: "a"}, &Client{userID: "b"}
	for range 95 {
		s.wrote(a, OpMessageCreate, 0, 3*time.Millisecond, false)
	}
	for range 4 {
		s.wrote(a, OpMessageCreate, 0, 150*time.Millisecond, false)
	}
	s.wrote(b, OpVoiceStateUpdate, 0, 3*time.Second, false)
	s.handled(b, OpVoiceJoin, stallThreshold, 0)
	m, _ := s.take().report(time.Now(), time.Now())
	if m["observed_users"] != "2" || m["slow_socket_users"] != "1" || m["write_p95_upper_ms"] != "5" || m["write_p99_upper_ms"] != "250" || m["write_peak_op"] != OpVoiceStateUpdate {
		t.Fatalf("bad aggregation: %v", m)
	}
}
