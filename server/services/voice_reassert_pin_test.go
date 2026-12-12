package services

import (
	"context"
	"testing"

	"github.com/akinalp/mqvi/models"
)

// A WebSocket reconnect re-registers voice with a voice_join for the channel the app is already in.
// In April 2026 that re-register ended the app's own call: the server answered every join with
// voice_replaced to the user's other connections, the same app's stale one among them. This pins what
// a re-register does today — keeps the session as it is and tells no one anything — so a change to
// the join rules cannot bring that back.
func TestReassert_KeepsTheSessionAndTellsNoOne(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("insider", openCh)
	h.join("member", openCh)

	muted, deafened, streaming, quality := true, true, true, "1080p"
	if err := updateWithoutApp(h.svc, "insider", &muted, &deafened, &streaming, &quality); err != nil {
		t.Fatal(err)
	}
	h.svc.applyVoiceModeration(context.Background(), audServer, "insider", models.VoiceModeration{ServerDeafened: true})
	// Set directly: a server mute also asks the SFU to mute, which is not under test here.
	h.svc.mu.Lock()
	h.svc.states["insider"].IsServerMuted = true
	h.svc.mu.Unlock()
	h.svc.WatchScreenShare("member", "insider", true)
	h.log.reset()

	// As the app sends it after a reconnect: its own flags, which the server's record outranks.
	if err := joinWithoutApp(h.svc, "insider", "insider", "insider", "", openCh, false, false); err != nil {
		t.Fatal(err)
	}

	got := h.svc.GetUserVoiceState("insider")
	if got == nil {
		t.Fatal("the re-register removed the voice state")
	}
	if got.ChannelID != openCh || !got.IsMuted || !got.IsDeafened || !got.IsStreaming ||
		got.ShareQuality != quality || !got.IsServerMuted || !got.IsServerDeafened {
		t.Fatalf("the re-register changed the session: %+v", *got)
	}
	if n := h.svc.GetScreenShareViewerCount("insider"); n != 1 {
		t.Fatalf("viewers after the re-register = %d, want 1", n)
	}
	for _, user := range []string{"insider", "member", "admin"} {
		if events := h.log.to(user); len(events) != 0 {
			t.Fatalf("%s was sent %s for a re-register", user, opsOf(events))
		}
	}
}
