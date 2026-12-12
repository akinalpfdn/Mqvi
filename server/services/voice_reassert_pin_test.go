package services

import (
	"context"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"
)

// A WebSocket reconnect re-registers voice with a voice_join for the channel the app is already in.
// In April 2026 that re-register ended the app's own call: the server answered every join with
// voice_replaced to the user's other connections, the same app's stale one among them. This pins what
// a re-register with nothing new does — keeps the session as it is and tells no one anything — so a
// change to the join rules cannot bring that back.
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

	// As the app sends it after a reconnect: its own flags, the same as the server's record.
	if err := joinWithoutApp(h.svc, "insider", "insider", "insider", "", openCh, true, true); err != nil {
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

// A mute or deafen the app changed while its socket was down never reached the server (the update is
// dropped on a closed socket); the re-register after the reconnect carries it. Measured 2026-12-13: the
// Android mic turned on 0.9 s after a resume stayed shown off to everyone, the phone included.
func TestReassert_ShouldTakeTheAppsMuteAndDeafenWhenTheyChangedWhileItsSocketWasDown(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("insider", openCh)
	h.join("member", openCh)

	muted, deafened, streaming, quality := true, true, true, "1080p"
	if err := updateWithoutApp(h.svc, "insider", &muted, &deafened, &streaming, &quality); err != nil {
		t.Fatal(err)
	}
	h.svc.mu.Lock()
	h.svc.states["insider"].IsServerMuted = true
	h.svc.mu.Unlock()
	h.svc.WatchScreenShare("member", "insider", true)
	h.log.reset()

	if err := joinWithoutApp(h.svc, "insider", "insider", "insider", "", openCh, false, false); err != nil {
		t.Fatal(err)
	}

	got := h.svc.GetUserVoiceState("insider")
	if got == nil || got.IsMuted || got.IsDeafened {
		t.Fatalf("the re-register did not take the app's flags: %+v", got)
	}
	if !got.IsStreaming || got.ShareQuality != quality || !got.IsServerMuted {
		t.Fatalf("the re-register changed what it does not carry: %+v", *got)
	}
	if n := h.svc.GetScreenShareViewerCount("insider"); n != 1 {
		t.Fatalf("viewers after the re-register = %d, want 1", n)
	}
	for _, user := range []string{"insider", "member"} {
		events := h.log.to(user)
		if len(events) != 1 || events[0].Op != ws.OpVoiceStateUpdate {
			t.Fatalf("%s was sent %s, want one voice_state_update", user, opsOf(events))
		}
		d := events[0].Data.(ws.VoiceStateUpdateBroadcast)
		if d.Action != "update" || d.IsMuted || d.IsDeafened || !d.IsStreaming || !d.IsServerMuted {
			t.Fatalf("%s was sent %+v", user, d)
		}
	}
}

// Another app's re-register with no intent keeps the silent refresh it had: its flags are not the
// owning app's, as UpdateStateFrom ignores another app's state too.
func TestReassert_ShouldNotTakeTheFlagsOfAnotherAppsReRegister(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("member", openCh)
	if err := h.svc.JoinVoice(ws.VoiceJoin{
		UserID: "insider", Username: "insider", DisplayName: "insider", ChannelID: openCh,
		IsMuted: true, App: appPC, Intent: ws.VoiceIntentJoin,
	}); err != nil {
		t.Fatal(err)
	}
	h.log.reset()

	if err := h.svc.JoinVoice(ws.VoiceJoin{
		UserID: "insider", Username: "insider", DisplayName: "insider", ChannelID: openCh,
		IsMuted: false, App: appPhone,
	}); err != nil {
		t.Fatal(err)
	}

	if got := h.svc.GetUserVoiceState("insider"); got == nil || !got.IsMuted {
		t.Fatalf("another app's re-register changed the owner's mute: %+v", got)
	}
	if events := h.log.to("member"); countOp(events, ws.OpVoiceStateUpdate) != 0 {
		t.Fatalf("member was sent %s for another app's re-register", opsOf(events))
	}
}
