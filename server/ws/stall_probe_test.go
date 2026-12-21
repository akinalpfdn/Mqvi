package ws

import (
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestStallProbeHeartbeat(t *testing.T) {
	for _, answer := range []bool{true, false} {
		name := "ignored"
		if answer {
			name = "answered"
		}
		t.Run(name, func(t *testing.T) {
			h := NewHub()
			h.register = make(chan *Client, 1)
			h.unregister = make(chan *Client, 1)
			handler := &Handler{hub: h, tokenValidator: staleNameToken{}, userInfoProvider: renamedUser{}, urlSigner: plainSigner{}}
			server := httptest.NewServer(http.HandlerFunc(handler.HandleConnection))
			defer server.Close()
			conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"?token=test", nil)
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			select {
			case c := <-h.register:
				defer c.markClosed()
			case <-time.After(3 * time.Second):
				t.Fatal("registration timed out")
			}
			if err := conn.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
				t.Fatal(err)
			}
			pings := 0
			conn.SetPingHandler(func(tag string) error {
				pings++
				if answer {
					for _, value := range []string{"wrong", tag, tag} {
						if err := conn.WriteMessage(websocket.PongMessage, []byte(value)); err != nil {
							return err
						}
					}
				}
				return nil
			})
			var ready Event
			if err := conn.ReadJSON(&ready); err != nil || ready.Op != OpReady {
				t.Fatalf("missing ready: %v", err)
			}
			for range 4 {
				if err := conn.WriteJSON(Event{Op: OpHeartbeat}); err != nil {
					t.Fatal(err)
				}
				kind, data, err := conn.ReadMessage()
				if err != nil || kind != websocket.TextMessage || string(data) != `{"op":"heartbeat_ack"}` {
					t.Fatalf("heartbeat changed: %s %v", data, err)
				}
			}
			// The third heartbeat was sent after ReadMessage processed the ping.
			// Its ack proves ReadPump has consumed any preceding control frames.
			w := h.stalls.take()
			if pings != 1 || w.probes != 1 || w.pingErrors != 0 || w.rtt.count > 1 || (w.rtt.count == 1) != answer {
				t.Fatalf("pings=%d window=%+v", pings, w)
			}
		})
	}
}

func TestStallProbeLatePong(t *testing.T) {
	h := NewHub()
	c := &Client{hub: h}
	p := &c.probe.pending
	p.Store(&pingSample{tag: "new", sent: time.Now().Add(-3 * time.Second)})
	for _, tag := range []string{"old", "", "new", "new"} {
		if err := c.observePong(tag); err != nil {
			t.Fatal(err)
		}
	}
	p.Store(&pingSample{tag: "last", sent: time.Now()})
	c.finishProbe()
	c.finishProbe()
	if err := c.observePong("last"); err != nil {
		t.Fatal(err)
	}
	w := h.stalls.take()
	if w.rtt.count != 1 || w.rtt.stalled != 1 || w.interrupted != 1 {
		t.Fatalf("late or duplicate response counted: %+v", w)
	}
}

// Fail the control write after a successful application heartbeat. The
// connection stays readable until WritePump closes it.
type failPingListener struct{ net.Listener }

func (l failPingListener) Accept() (net.Conn, error) {
	conn, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return failPingConn{conn}, nil
}

type failPingConn struct{ net.Conn }

func (c failPingConn) Write(b []byte) (int, error) {
	if len(b) > 0 && b[0] == 0x80|websocket.PingMessage {
		return 0, net.ErrClosed
	}
	return c.Conn.Write(b)
}

func TestStallPingWriteFailureClosesSocket(t *testing.T) {
	h := NewHub()
	h.register = make(chan *Client, 1)
	h.unregister = make(chan *Client, 1)
	handler := &Handler{hub: h, tokenValidator: staleNameToken{}, userInfoProvider: renamedUser{}, urlSigner: plainSigner{}}
	srv := httptest.NewUnstartedServer(http.HandlerFunc(handler.HandleConnection))
	srv.Listener = failPingListener{srv.Listener}
	srv.Start()
	defer srv.Close()
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"?token=test", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := conn.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	var event Event
	if err := conn.ReadJSON(&event); err != nil || event.Op != OpReady {
		t.Fatalf("ready: %v", err)
	}
	c := <-h.register
	defer c.markClosed()
	if err := conn.WriteJSON(Event{Op: OpHeartbeat}); err != nil {
		t.Fatal(err)
	}
	if err := conn.ReadJSON(&event); err != nil || event.Op != OpHeartbeatAck {
		t.Fatalf("heartbeat ack: %v", err)
	}
	select {
	case <-h.unregister:
		w := h.stalls.take()
		if w.pingErrors != 1 || w.interrupted != 0 || w.writeErrors != 0 {
			t.Fatalf("unexpected ping accounting: %+v", w)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("broken socket left open after ping write failure")
	}
}
