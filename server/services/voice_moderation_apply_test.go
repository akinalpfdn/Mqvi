package services

import (
	"context"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"
)

// ApplyVoiceModeration follows the stored row onto a live session: only a session in that server, only
// when a flag differs. Deafen only below: a mute also calls the SFU, which these do not model.

func TestApplyVoiceModeration_ShouldUpdateASessionInThatServer(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("insider", openCh)
	h.join("member", openCh)
	h.log.reset()

	h.svc.applyVoiceModeration(context.Background(), audServer, "insider", models.VoiceModeration{ServerDeafened: true})

	if st := h.svc.GetUserVoiceState("insider"); st == nil || !st.IsServerDeafened || st.IsServerMuted {
		t.Fatalf("session %+v, want server deafened only", st)
	}
	h.requireReceived("member", ws.OpVoiceStateUpdate, "update", openCh)
}

func TestApplyVoiceModeration_ShouldLeaveASessionInAnotherServerAlone(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("insider", otherCh)
	h.log.reset()

	h.svc.applyVoiceModeration(context.Background(), audServer, "insider", models.VoiceModeration{ServerDeafened: true})

	if st := h.svc.GetUserVoiceState("insider"); st == nil || st.IsServerDeafened {
		t.Fatalf("a flag of %s reached a session in %s: %+v", audServer, otherSrv, st)
	}
	if got := h.log.to("insider"); len(got) != 0 {
		t.Fatalf("insider was told %s about another server's flag", opsOf(got))
	}
}

func TestApplyVoiceModeration_ShouldSayNothingWhenNothingChanges(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("insider", openCh)
	h.join("member", openCh)
	h.svc.applyVoiceModeration(context.Background(), audServer, "insider", models.VoiceModeration{ServerDeafened: true})
	h.log.reset()

	h.svc.applyVoiceModeration(context.Background(), audServer, "insider", models.VoiceModeration{ServerDeafened: true})

	if got := h.log.to("member"); len(got) != 0 {
		t.Fatalf("member got %s for a flag that did not change", opsOf(got))
	}
}

func TestApplyVoiceModeration_ShouldDoNothingForSomeoneNotInVoice(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("member", openCh)
	h.log.reset()

	h.svc.applyVoiceModeration(context.Background(), audServer, "insider", models.VoiceModeration{ServerDeafened: true})

	if st := h.svc.GetUserVoiceState("insider"); st != nil {
		t.Fatalf("a session appeared: %+v", st)
	}
	if got := h.log.to("member"); len(got) != 0 {
		t.Fatalf("member got %s about someone not in voice", opsOf(got))
	}
}

func TestModerationTarget_ShouldNameTheServerTheTargetIsInVoiceIn(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("insider", otherCh)

	got, err := h.svc.ModerationTarget(context.Background(), "admin", "insider")

	if err != nil || got != otherSrv {
		t.Fatalf("got %q, %v; want %q", got, err, otherSrv)
	}
}
