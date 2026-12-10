package ratelimit

import (
	"testing"
	"time"
)

func newLogin(t *testing.T, max int, window time.Duration) *LoginRateLimiter {
	l := NewLoginRateLimiter(max, window)
	t.Cleanup(l.Stop)
	return l
}

func TestRefund_ShouldMakeASuccessFreeWithoutClearingFailures(t *testing.T) {
	l := newLogin(t, 5, time.Minute)
	for i := 0; i < 4; i++ {
		l.Allow("ip") // four wrong passwords
	}
	ok, window := l.Attempt("ip") // fifth attempt is a correct password
	if !ok {
		t.Fatal("fifth attempt refused")
	}
	l.Refund("ip", window)

	if !l.Allow("ip") {
		t.Fatal("the success was charged: the next attempt should be the fifth")
	}
	if l.Allow("ip") {
		t.Fatal("the success wiped the earlier failures: a sixth failure got through")
	}
}

func TestRefund_ShouldIgnoreAnAttemptFromAnEarlierWindow(t *testing.T) {
	l := newLogin(t, 2, 20*time.Millisecond)
	_, old := l.Attempt("ip")
	time.Sleep(30 * time.Millisecond)
	l.Allow("ip") // opens a new window with one failure
	l.Allow("ip") // second failure: at the limit
	l.Refund("ip", old)
	if l.Allow("ip") {
		t.Fatal("a refund for the old window took a failure off the new one")
	}
}

func TestRefund_ShouldDoNothingForAnUnknownKey(t *testing.T) {
	l := newLogin(t, 1, time.Minute)
	l.Refund("ip", time.Now())
	if !l.Allow("ip") {
		t.Fatal("refund on an empty bucket changed the limit")
	}
	if l.Allow("ip") {
		t.Fatal("refund on an empty bucket left credit behind")
	}
}
