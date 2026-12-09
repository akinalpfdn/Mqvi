package services

import (
	"testing"
	"time"

	"github.com/akinalp/mqvi/ws"
)

func keyedCallService(grace time.Duration) (*p2pCallService, *recordingHub) {
	svc, hub := activeCallService(grace)
	svc.activeCalls["x"].CallerEndKey = "caller-key"
	svc.activeCalls["x"].ReceiverEndKey = "rcv-key"
	return svc, hub
}

func waitForEnd(t *testing.T, hub *recordingHub, user string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for len(hub.eventsFor(user, ws.OpP2PCallEnd)) == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if len(hub.eventsFor(user, ws.OpP2PCallEnd)) == 0 {
		t.Fatal("the call never ended")
	}
}

// Android freezes the page in the background and its socket dies, while the native media runs
// on. The 20 s window hung such a call up; the keep-alives hold it as long as they come.
func TestKeepCallAlive_HoldsTheCallWhileTheyComeAndEndsItAfter(t *testing.T) {
	svc, hub := keyedCallService(60 * time.Millisecond)
	svc.HandleSessionDisconnect("rcv", "rcv-sess", false)

	for i := 0; i < 10; i++ {
		time.Sleep(20 * time.Millisecond)
		if err := svc.KeepCallAlive("x", "rcv-key"); err != nil {
			t.Fatalf("KeepCallAlive: %v", err)
		}
	}
	if !callExists(svc, "x") {
		t.Fatal("the call ended while the native media said it was alive")
	}

	waitForEnd(t, hub, "caller")
	if callExists(svc, "x") {
		t.Fatal("the call outlived its keep-alives")
	}
}

// A key reaches only its own side: the caller's keep-alives cannot hold a call whose receiver is
// gone, and a wrong key or another call's id does nothing.
func TestKeepCallAlive_ReachesOnlyItsOwnSide(t *testing.T) {
	svc, hub := keyedCallService(60 * time.Millisecond)
	svc.HandleSessionDisconnect("rcv", "rcv-sess", false)

	for _, wrong := range []string{"", "nope", "rcv-key "} {
		if err := svc.KeepCallAlive("x", wrong); err == nil {
			t.Errorf("key %q was accepted", wrong)
		}
	}
	if err := svc.KeepCallAlive("other", "rcv-key"); err == nil {
		t.Error("a key was accepted for a call it does not belong to")
	}
	for i := 0; i < 5; i++ {
		time.Sleep(20 * time.Millisecond)
		_ = svc.KeepCallAlive("x", "caller-key") // the live side; must not hold the dead one's window
	}
	waitForEnd(t, hub, "caller")
}

// With the socket alive there is no window: a keep-alive opens none.
func TestKeepCallAlive_OpensNoWindow(t *testing.T) {
	svc, _ := keyedCallService(time.Hour)

	if err := svc.KeepCallAlive("x", "rcv-key"); err != nil {
		t.Fatalf("KeepCallAlive: %v", err)
	}
	svc.mu.RLock()
	timers := len(svc.graceTimers)
	svc.mu.RUnlock()
	if timers != 0 {
		t.Errorf("a keep-alive opened %d windows", timers)
	}
}

// An iOS owner's window is the native-media ceiling; a keep-alive must not cut it to 20 s.
func TestKeepCallAlive_LeavesANativeCeilingAlone(t *testing.T) {
	svc, hub := keyedCallService(20 * time.Millisecond)
	svc.HandleSessionDisconnect("rcv", "rcv-sess", true)

	if err := svc.KeepCallAlive("x", "rcv-key"); err != nil {
		t.Fatalf("KeepCallAlive: %v", err)
	}
	time.Sleep(80 * time.Millisecond)
	if !callExists(svc, "x") {
		t.Fatal("a keep-alive shortened the native-media ceiling to the grace window")
	}
	if n := len(hub.eventsFor("caller", ws.OpP2PCallEnd)); n != 0 {
		t.Errorf("the caller was told the call ended (%d)", n)
	}
}

// The interval reaches the app with its key: a quarter of the grace window, so one or two lost
// requests on a mobile network still leave a live one inside the window (review, 2026-12-09:
// a fixed 10 s client interval against a 20 s window dropped the call on one failed request).
func TestKeepAliveInterval_TravelsWithEveryEndKey(t *testing.T) {
	svc, hub, _ := ringingCallService()
	svc.graceWindow = 20 * time.Second
	svc.activeCalls["x"].CallerEndKey = "caller-key"

	if err := svc.AcceptCall("rcv", "phone-sess", "phone-app", "phone-dev", "x"); err != nil {
		t.Fatalf("AcceptCall: %v", err)
	}
	accept := hub.eventsFor("rcv", ws.OpP2PCallAccept)
	if got := accept[0].Data.(map[string]string)["keep_alive_ms"]; got != "5000" {
		t.Errorf("accept carried keep_alive_ms %q, want 5000", got)
	}

	state := *svc.activeCalls["x"]
	svc.sendCallState("caller", "x", &state)
	replies := hub.eventsFor("caller", ws.OpP2PCallAccept)
	if got := replies[len(replies)-1].Data.(map[string]string)["keep_alive_ms"]; got != "5000" {
		t.Errorf("state reply carried keep_alive_ms %q, want 5000", got)
	}
}

// No window means a dead socket ends the call at once: nothing to keep alive.
func TestKeepAliveInterval_AbsentWithoutAGraceWindow(t *testing.T) {
	svc, hub, _ := ringingCallService()
	svc.graceWindow = 0
	if err := svc.AcceptCall("rcv", "phone-sess", "phone-app", "phone-dev", "x"); err != nil {
		t.Fatalf("AcceptCall: %v", err)
	}
	if got, ok := hub.eventsFor("rcv", ws.OpP2PCallAccept)[0].Data.(map[string]string)["keep_alive_ms"]; ok {
		t.Errorf("keep_alive_ms %q sent with no grace window", got)
	}
}

func TestKeepAliveInterval_HasAFloor(t *testing.T) {
	svc, _ := activeCallService(2 * time.Second)
	if got := svc.keepAliveInterval(); got != "1000" {
		t.Errorf("interval for a 2 s window = %q, want the 1000 ms floor", got)
	}
}
