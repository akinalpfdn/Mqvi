package services

import (
	"context"
	"fmt"
	"math/rand"
	"sync"
	"testing"
	"time"

	"github.com/akinalp/mqvi/ws"
)

// The courier's table, checked under arbitrary timing. For each seed the engine follows hand-overs after
// random delays, ignores some (it was still joining), and drops and comes back at random; the moderator
// moves the user around, kicks them, or the user joins a channel themselves. Throughout, and at the end:
//
//  1. The engine is never heard (present with its speaking right) in a room that is not its call's
//     channel for longer than heardLimit: the courier finds and silences it within a tick or two.
//  2. The user is never taken out of the channel their call is in.
//  3. At the end the engine is in its call's channel and nowhere else, or nowhere if it left voice —
//     unless the courier gave up on it and told the page (a fallback), which a test has no page to follow.
//
// A kick while no move is under way is not the courier's: an engine that comes back on its old token after
// it is kept by the reconcile sweep's rule for members who may connect (pre-existing). From such a kick on,
// the scenario is not checked.

const heardLimit = 150 * time.Millisecond

// sampleCap is the most one sample counts for: on a busy machine the test's own process stands still, the
// courier with it, and that time is nobody's delay.
const sampleCap = 10 * time.Millisecond

var randomChannels = []string{"ch-a", "ch-b", "ch-c", "ch-d"}

func TestCourier_HoldsItsInvariantsUnderRandomTiming(t *testing.T) {
	for seed := int64(1); seed <= 64; seed++ {
		seed := seed
		t.Run(fmt.Sprintf("seed-%d", seed), func(t *testing.T) {
			t.Parallel()
			runCourierScenario(t, seed)
		})
	}
}

func runCourierScenario(t *testing.T, seed int64) {
	rng := rand.New(rand.NewSource(seed))
	var rngMu sync.Mutex
	random := func(n int) int {
		rngMu.Lock()
		defer rngMu.Unlock()
		return rng.Intn(n)
	}

	sfu := newHandoverSFU(t)
	sfu.delayFn = func() time.Duration { return time.Duration(random(60)) * time.Millisecond }
	sfu.ignoreFn = func() bool { return random(5) == 0 }
	svc := moveSvc(t, sfu)
	svc.courierTiming = courierTiming{tick: 5 * time.Millisecond, resend: 40 * time.Millisecond, deadline: 400 * time.Millisecond}

	callChannel := func() (string, bool) {
		svc.mu.RLock()
		defer svc.mu.RUnlock()
		st, ok := svc.states["moved"]
		if !ok {
			return "", false
		}
		return st.ChannelID, true
	}

	// Invariant 2: never out of the channel the call is in. The hook runs inside the fake's lock; the voice
	// service never calls LiveKit under its own, so taking it here cannot deadlock.
	var violations []string
	var violationsMu sync.Mutex
	unchecked := false // a kick while no move was under way (see above)
	violate := func(format string, args ...any) {
		violationsMu.Lock()
		if !unchecked {
			violations = append(violations, fmt.Sprintf(format, args...))
		}
		violationsMu.Unlock()
	}
	sfu.mu.Lock()
	sfu.onRemove = func(room, identity string) {
		if identity != "moved" || !sfu.present[room]["moved"] {
			return
		}
		if ch, ok := callChannel(); ok && fixedRoomName("srv1", ch) == room {
			violate("removed from %s, the channel the call is in", room)
		}
	}
	sfu.mu.Unlock()

	// Invariant 1, sampled.
	stop := make(chan struct{})
	sampled := make(chan struct{})
	go func() {
		defer close(sampled)
		heardFor := map[string]time.Duration{}
		last := time.Now()
		for {
			select {
			case <-stop:
				return
			case <-time.After(2 * time.Millisecond):
			}
			sfu.mu.Lock()
			ch, inVoice := callChannel()
			elapsed := min(time.Since(last), sampleCap)
			last = time.Now()
			for room, ids := range sfu.present {
				heard := ids["moved"] && !sfu.silenced[roomIdentity{room, "moved"}] && (!inVoice || room != fixedRoomName("srv1", ch))
				if !heard {
					delete(heardFor, room)
					continue
				}
				heardFor[room] += elapsed
				if heardFor[room] > heardLimit {
					violate("heard in %s for %s while the call is in %q (in voice %v)", room, heardFor[room].Round(time.Millisecond), ch, inVoice)
					delete(heardFor, room)
				}
			}
			sfu.mu.Unlock()
		}
	}()

	// The scenario.
	kicked := false
	for step := 0; step < 3+random(6) && !kicked; step++ {
		time.Sleep(time.Duration(random(40)) * time.Millisecond)
		ch, inVoice := callChannel()
		if !inVoice {
			break
		}
		switch roll := random(10); {
		case roll < 6: // a move
			to := randomChannels[random(len(randomChannels))]
			if to != ch {
				err := svc.MoveUser(context.Background(), "mover", "moved", to) // refused when it raced a leave
				t.Logf("move %s -> %s: %v", ch, to, err)
			}
		case roll < 7: // kicked
			running := courierRunning(svc, "moved")
			violationsMu.Lock()
			unchecked = !running
			violationsMu.Unlock()
			err := svc.AdminDisconnectUser(context.Background(), "mover", "moved")
			t.Logf("kick from %s: %v (courier running %v)", ch, err, running)
			kicked = true
		case roll < 8: // a join of their own: the page connects there, replacing the engine
			to := randomChannels[random(len(randomChannels))]
			if to == ch {
				continue
			}
			t.Logf("own join %s -> %s", ch, to)
			// As a page joins: the token first, then the connect, then the websocket join.
			if _, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", to); err != nil {
				t.Logf("own join token refused: %v", err)
				continue
			}
			if err := joinWithoutApp(svc, "moved", "moved", "moved", "", to, false, false); err == nil {
				sfu.mu.Lock()
				sfu.engineGen++
				for _, ids := range sfu.present {
					delete(ids, "moved")
				}
				sfu.placeLocked("moved", fixedRoomName("srv1", to))
				sfu.mu.Unlock()
			}
		default: // the engine drops and comes back where it was
			sfu.mu.Lock()
			var at string
			for room, ids := range sfu.present {
				if ids["moved"] {
					at = room
				}
			}
			t.Logf("engine drops from %q", at)
			if at != "" {
				delete(sfu.present[at], "moved")
				sfu.arriveLocked("moved", at, time.Duration(random(50))*time.Millisecond, sfu.engineGen)
			}
			sfu.mu.Unlock()
		}
	}

	// Settle: the courier done, and the engine's last join landed.
	deadline := time.Now().Add(5 * time.Second)
	arriving := func() bool {
		sfu.mu.Lock()
		defer sfu.mu.Unlock()
		return sfu.arriving > 0
	}
	for (courierRunning(svc, "moved") || arriving()) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	time.Sleep(100 * time.Millisecond)
	close(stop)
	<-sampled

	if courierRunning(svc, "moved") {
		t.Fatalf("seed %d: the courier never finished", seed)
	}
	violationsMu.Lock()
	for _, v := range violations {
		t.Errorf("seed %d: %s", seed, v)
	}
	violationsMu.Unlock()

	// Invariant 3.
	if unchecked {
		return
	}
	ch, inVoice := callChannel()
	sfu.mu.Lock()
	var at []string
	for room, ids := range sfu.present {
		if ids["moved"] {
			at = append(at, room)
		}
	}
	sfu.mu.Unlock()
	gaveUp := len(sfu.eventsFor("moved", ws.OpVoiceMoveFallback)) > 0
	switch {
	case !inVoice && len(at) != 0:
		t.Errorf("seed %d: out of voice but still in %v", seed, at)
	case inVoice && !gaveUp && (len(at) != 1 || at[0] != fixedRoomName("srv1", ch)):
		t.Errorf("seed %d: the call is in %s but the engine is in %v", seed, ch, at)
	}
}
