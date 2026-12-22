package ws

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/gorilla/websocket"
)

// A graceful shutdown has to tell each connection it is going down BEFORE it closes the socket, so
// the client reconnects deliberately instead of discovering the drop on its own backoff.
//
// The ordering is the whole point and it is fragile: trySend refuses to enqueue once done is
// closed (it must never send on a channel being torn down). So if the close were moved ahead of
// the notify — the obvious "simplification" — the frame would silently never be enqueued and the
// feature would be dead with nothing to show for it. This asserts the frame is actually sitting in
// the send buffer, which only happens if the notify ran while done was still open.
func TestHubShutdown_NotifiesEachClientBeforeClosingIt(t *testing.T) {
	h := newHub()
	c := join(h, "u1", nil, nil)

	h.Shutdown()

	select {
	case frame := <-c.send:
		data := frame.data
		var e Event
		if err := json.Unmarshal(data, &e); err != nil {
			t.Fatalf("the enqueued frame is not valid JSON: %v", err)
		}
		if e.Op != OpServerShutdown {
			t.Errorf("enqueued frame op = %q, want %q — the client was closed without being told", e.Op, OpServerShutdown)
		}
	default:
		t.Fatal("no shutdown frame was enqueued — the close ran before the notify, so the client never hears it")
	}

	select {
	case <-c.done:
	default:
		t.Error("the connection was not closed after shutdown")
	}

	if len(h.clients) != 0 || len(h.serverClients) != 0 {
		t.Errorf("hub maps not cleared after shutdown: clients=%d serverClients=%d", len(h.clients), len(h.serverClients))
	}
}

// A lagging client with a full send buffer must not hold up the shutdown of everyone else. trySend
// is non-blocking, so a full buffer is skipped, not waited on.
func TestHubShutdown_DoesNotBlockOnAClientWhoseBufferIsFull(t *testing.T) {
	h := newHub()
	full := join(h, "slow", nil, nil)
	for len(full.send) < cap(full.send) {
		full.send <- queuedFrame{data: []byte("already queued")}
	}

	done := make(chan struct{})
	go func() {
		h.Shutdown()
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Shutdown blocked on a client whose send buffer was full")
	}

	select {
	case <-full.done:
	default:
		t.Error("the lagging client was not closed")
	}
}

// An upgrade can finish between the shutdown snapshot and the grace deadline.
func TestShutdownRejectsLateRegistrations(t *testing.T) {
	h := NewHub()
	c := join(h, "existing", nil, nil)
	done := make(chan struct{})
	go func() { h.Shutdown(); close(done) }()
	select {
	case frame := <-c.send:
		if frame.op != OpServerShutdown {
			t.Errorf("unattributed shutdown write: %q", frame.op)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no shutdown notice")
	}
	if h.addClient(&Client{userID: "late", done: make(chan struct{})}) {
		t.Error("accepted a connection outside the shutdown snapshot")
	}
	<-done
	if len(h.connectionLogs) != 0 {
		t.Error("late registration wrote a connection log")
	}
}

func TestShutdownWaitsForFinalSocketTimings(t *testing.T) {
	h := NewHub()
	h.register = make(chan *Client, 1)
	h.unregister = make(chan *Client, 1)
	handler := &Handler{hub: h, tokenValidator: staleNameToken{}, userInfoProvider: renamedUser{}, urlSigner: plainSigner{}}
	srv := httptest.NewServer(http.HandlerFunc(handler.HandleConnection))
	defer srv.Close()
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + "?token=test&ws_timing=ios"
	conn, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := conn.SetReadDeadline(time.Now().Add(4 * time.Second)); err != nil {
		t.Fatal(err)
	}
	var ready Event
	if err := conn.ReadJSON(&ready); err != nil || ready.Op != OpReady {
		t.Fatalf("ready: %v", err)
	}
	if !h.addClient(<-h.register) {
		t.Fatal("registration failed")
	}

	// Leave ready unacknowledged. It must be counted on WritePump exit.
	h.Shutdown()
	var shutdown Event
	if err := conn.ReadJSON(&shutdown); err != nil || shutdown.Op != OpServerShutdown {
		t.Fatalf("shutdown: %v", err)
	}
	if c, resp, err := websocket.DefaultDialer.Dial(url, nil); err == nil {
		c.Close()
		t.Fatal("late upgrade accepted")
	} else if resp == nil || resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("unexpected upgrade result: %v", err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	h.RunConnectionLogs(ctx)
	logger := &stallLogger{t: t}
	h.RunStallReports(ctx, logger)
	if len(h.connectionLogs) != 0 || len(logger.reports) != 1 || logger.reports[0]["partial"] != "true" ||
		logger.reports[0]["ios_interrupted"] != "1" || logger.reports[0]["write_count"] != "2" {
		t.Fatalf("incomplete final drain: %v", logger.reports)
	}
}

func TestShutdownBoundsStuckUpgrade(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := NewHub()
		if !h.beginUpgrade() {
			t.Fatal("initial upgrade rejected")
		}
		defer h.sockets.Done()
		start := time.Now()
		h.Shutdown()
		if elapsed := time.Since(start); elapsed <= serverShutdownGrace || elapsed > 2*time.Second {
			t.Fatalf("unexpected socket drain budget: %s", elapsed)
		}
	})
}
