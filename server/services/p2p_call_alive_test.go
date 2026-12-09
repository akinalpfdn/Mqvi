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
