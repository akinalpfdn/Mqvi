package services

import (
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
)

func TestSpeakLedger_ShouldKeepAReadUntilAChangeInItsScope(t *testing.T) {
	tests := []struct {
		name  string
		bump  func(l *speakLedger)
		valid bool
	}{
		{"no change", func(*speakLedger) {}, true},
		{"its channel's override", func(l *speakLedger) { l.bumpChannel("ch1") }, false},
		{"its server's roles", func(l *speakLedger) { l.bumpServer("srv1") }, false},
		{"its user's roles", func(l *speakLedger) { l.bumpUser("u1") }, false},
		{"another channel", func(l *speakLedger) { l.bumpChannel("ch2") }, true},
		{"another server", func(l *speakLedger) { l.bumpServer("srv2") }, true},
		{"another user", func(l *speakLedger) { l.bumpUser("u2") }, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			l := newSpeakLedger()
			l.record("srv1", "ch1", "u1", models.PermAll, l.stamp("srv1", "ch1", "u1"))

			tc.bump(l)

			if _, ok := l.speak("srv1", "ch1", "u1"); ok != tc.valid {
				t.Fatalf("valid = %v, want %v", ok, tc.valid)
			}
		})
	}
}

// A read stamped before a change is stale even when it is recorded after it: whatever it read may predate
// the change (an old row, a cached value).
func TestSpeakLedger_ShouldTreatAReadStampedBeforeAChangeAsStale(t *testing.T) {
	l := newSpeakLedger()
	stamp := l.stamp("srv1", "ch1", "u1")
	l.bumpServer("srv1")

	l.record("srv1", "ch1", "u1", models.PermAll, stamp)

	if _, ok := l.speak("srv1", "ch1", "u1"); ok {
		t.Fatal("a read from before the change was taken as current")
	}
	if l.current("srv1", "ch1", "u1", stamp) {
		t.Fatal("the stamp from before the change was taken as current")
	}
}

func TestSpeakLedger_ShouldPruneTheValuesNoLongerAsked(t *testing.T) {
	l := newSpeakLedger()
	l.record("srv1", "ch1", "kept", models.PermAll, l.stamp("srv1", "ch1", "kept"))
	l.record("srv1", "ch1", "gone", models.PermAll, l.stamp("srv1", "ch1", "gone"))

	l.prune(func(userID, _ string) bool { return userID == "kept" })

	if _, ok := l.speak("srv1", "ch1", "kept"); !ok {
		t.Fatal("a value still asked for was pruned")
	}
	if _, ok := l.speak("srv1", "ch1", "gone"); ok {
		t.Fatal("a value no longer asked for was kept")
	}
}

func TestWebhookWatch_ShouldReportAJoinWhoseWebhookNeverCame(t *testing.T) {
	now := time.Unix(10_000, 0)
	aged := now.Add(-webhookDeliveryGrace - time.Minute).Unix()
	w := newWebhookWatch()

	if w.check("lk1", 100, 0, now) {
		t.Fatal("the first sweep sets the baseline; it reports nothing")
	}
	if !w.check("lk1", aged, aged, now) {
		t.Fatal("a join old enough, after the baseline and every webhook, was not reported")
	}
	if w.check("lk1", aged, aged, now.Add(time.Minute)) {
		t.Fatal("reported again within webhookReportEvery")
	}
}

func TestWebhookWatch_ShouldStayQuietWhileWebhooksArrive(t *testing.T) {
	now := time.Unix(10_000, 0)
	aged := now.Add(-webhookDeliveryGrace - time.Minute).Unix()
	w := newWebhookWatch()
	w.check("lk1", 100, 0, now)

	w.seen("lk1", aged) // the join's own webhook

	if w.check("lk1", aged, aged, now) {
		t.Fatal("reported a join whose webhook arrived")
	}
	if w.check("lk1", aged, 0, now) {
		t.Fatal("reported with no join old enough to have its webhook")
	}
}

func TestWebhookWatch_ShouldNotReportJoinsFromBeforeTheFirstSweep(t *testing.T) {
	now := time.Unix(10_000, 0)
	aged := now.Add(-webhookDeliveryGrace - time.Minute).Unix()
	w := newWebhookWatch()

	w.check("lk1", aged, aged, now) // their webhooks went to the previous process

	if w.check("lk1", aged, aged, now.Add(time.Minute)) {
		t.Fatal("reported a join from before this process's first sweep")
	}
}
