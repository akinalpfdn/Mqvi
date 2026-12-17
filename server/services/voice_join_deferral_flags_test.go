package services

import (
	"errors"
	"testing"

	"github.com/akinalp/mqvi/ws"
)

// A join waiting on a read (deferJoin) used to land with the flags it was sent with, while the app's
// mute changes meanwhile went nowhere: a re-assert put an older mute back over a newer one, and a new
// join dropped every change made while it waited.

func joinMuted(h *deferralHarness, muted bool) error {
	return h.svc.JoinVoice(ws.VoiceJoin{UserID: "u1", Username: "name-u1", ChannelID: "vc", IsMuted: muted})
}

func (h *deferralHarness) setMuted(t *testing.T, muted bool) {
	t.Helper()
	if err := h.svc.UpdateStateFrom("u1", "", ws.VoiceStateUpdateRequestData{IsMuted: &muted}); err != nil {
		t.Fatal(err)
	}
}

func TestDeferredJoin_ShouldNotPutAnOlderMuteBackOverANewerOne(t *testing.T) {
	h := newDeferralHarness(t, grants{"u1:vc": connect})
	if err := joinMuted(h, false); err != nil {
		t.Fatal(err)
	}
	// The re-assert after a reconnect, sent while the app was muted, waits on the channel read.
	h.channels.set(true)
	if err := joinMuted(h, true); !errors.Is(err, ErrVoiceJoinDeferred) {
		t.Fatalf("re-assert: %v, want deferred", err)
	}

	h.setMuted(t, false) // the user unmutes meanwhile
	h.channels.set(false)
	settle()

	if got := h.svc.GetUserVoiceState("u1"); got == nil || got.IsMuted {
		t.Fatalf("the deferred re-assert put the old mute back: %+v", got)
	}
}

func TestDeferredJoin_ShouldLandWithTheMuteChangedWhileItWaited(t *testing.T) {
	h := newDeferralHarness(t, grants{"u1:vc": connect})
	h.perms.set(true, grants{"u1:vc": connect})
	if err := joinMuted(h, true); !errors.Is(err, ErrVoiceJoinDeferred) {
		t.Fatalf("join: %v, want deferred", err)
	}

	h.setMuted(t, false)
	h.perms.set(false, grants{"u1:vc": connect})
	waitFor(t, "the deferred join", func() bool { return h.svc.GetUserVoiceState("u1") != nil })

	if got := h.svc.GetUserVoiceState("u1"); got.IsMuted {
		t.Fatalf("the deferred join dropped the unmute made while it waited: %+v", *got)
	}
}

func TestDeferredJoin_ShouldNotTakeAnotherAppsMute(t *testing.T) {
	h := newDeferralHarness(t, grants{"u1:vc": connect})
	h.perms.set(true, grants{"u1:vc": connect})
	if err := h.svc.JoinVoice(ws.VoiceJoin{UserID: "u1", Username: "name-u1", ChannelID: "vc", IsMuted: true, App: appPhone, Intent: ws.VoiceIntentJoin}); !errors.Is(err, ErrVoiceJoinDeferred) {
		t.Fatalf("join: %v, want deferred", err)
	}

	unmuted := false
	if err := h.svc.UpdateStateFrom("u1", appPC, ws.VoiceStateUpdateRequestData{IsMuted: &unmuted}); err != nil {
		t.Fatal(err)
	}
	h.perms.set(false, grants{"u1:vc": connect})
	waitFor(t, "the deferred join", func() bool { return h.svc.GetUserVoiceState("u1") != nil })

	if got := h.svc.GetUserVoiceState("u1"); !got.IsMuted {
		t.Fatalf("another app's update changed the waiting join's mute: %+v", *got)
	}
}
