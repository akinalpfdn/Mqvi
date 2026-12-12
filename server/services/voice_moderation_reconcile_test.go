package services

import (
	"slices"
	"testing"
	"time"

	"github.com/livekit/protocol/livekit"

	"github.com/akinalp/mqvi/models"
)

// The reconciliation sweep writes a server mute or deafen the SFU missed: a change made between a
// channel switch's token and its join went to the room being left (reported 2026-12-13), or a write
// failed its retries. "moved" is in ch-a; its session's flags are set as a join reading them would.

func setSessionFlags(svc *voiceService, muted, deafened bool) {
	svc.mu.Lock()
	defer svc.mu.Unlock()
	svc.states["moved"].IsServerMuted = muted
	svc.states["moved"].IsServerDeafened = deafened
}

var (
	tokenMicAllowed  = &livekit.ParticipantPermission{CanSubscribe: true, CanPublish: true}
	tokenMicWithheld = &livekit.ParticipantPermission{CanSubscribe: true, CanPublish: true, CanPublishSources: serverMuteAllowedSources()}
)

func micAllowedBy(p *livekit.ParticipantPermission) bool {
	return p.GetCanPublish() && (len(p.GetCanPublishSources()) == 0 || slices.Contains(p.GetCanPublishSources(), livekit.TrackSource_MICROPHONE))
}

func TestReconcile_ShouldWriteAServerDeafenTheParticipantMissed(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	sfu.hold(roomA, "moved", nil, tokenMicAllowed) // the target token, minted before the deafen
	setSessionFlags(svc, false, true)

	svc.sweepLiveKitReconciliation()

	if got := sfu.heldBy(roomA, "moved").GetAttributes()[serverDeafenedAttribute]; got != "1" {
		t.Fatalf("attribute %q after the sweep, want \"1\": the member keeps hearing everyone", got)
	}
}

func TestReconcile_ShouldClearAServerDeafenTheSessionLifted(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	sfu.hold(roomA, "moved", map[string]string{serverDeafenedAttribute: "1"}, tokenMicAllowed)
	setSessionFlags(svc, false, false)

	svc.sweepLiveKitReconciliation()

	if _, still := sfu.heldBy(roomA, "moved").GetAttributes()[serverDeafenedAttribute]; still {
		t.Fatal("the deafen attribute survived the sweep: the native app stays silent")
	}
}

func TestReconcile_ShouldWithholdTheMicOfAServerMutedParticipant(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	sfu.hold(roomA, "moved", nil, tokenMicAllowed)
	setSessionFlags(svc, true, false)

	svc.sweepLiveKitReconciliation()

	p := sfu.heldBy(roomA, "moved").GetPermission()
	if micAllowedBy(p) || !p.GetCanPublish() {
		t.Fatalf("permission after the sweep %v: want publishing without the microphone", p)
	}
}

func TestReconcile_ShouldGiveTheMicBackWhenTheSessionIsNotMuted(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	sfu.hold(roomA, "moved", nil, tokenMicWithheld)
	setSessionFlags(svc, false, false)

	svc.sweepLiveKitReconciliation()

	if p := sfu.heldBy(roomA, "moved").GetPermission(); !micAllowedBy(p) {
		t.Fatalf("permission after the sweep %v: the lifted member still cannot speak", p)
	}
}

func TestReconcile_ShouldWriteNothingWhenTheSFUAgrees(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	sfu.hold(roomA, "moved", map[string]string{serverDeafenedAttribute: "1"}, tokenMicWithheld)
	setSessionFlags(svc, true, true)
	sfu.mu.Lock()
	before := len(sfu.updates)
	sfu.mu.Unlock()

	svc.sweepLiveKitReconciliation()

	sfu.mu.Lock()
	after := len(sfu.updates)
	sfu.mu.Unlock()
	if after != before {
		t.Fatalf("%d updates for a participant that already holds the session's flags", after-before)
	}
}

// A member who may not speak publishes nothing either way: no mismatch to repair, sweep after sweep.
func TestReconcile_ShouldLeaveAMemberWithoutSpeakAlone(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	sfu.hold(roomA, "moved", nil, &livekit.ParticipantPermission{CanSubscribe: true})
	setSessionFlags(svc, true, false)
	sfu.mu.Lock()
	before := len(sfu.updates)
	sfu.mu.Unlock()

	svc.sweepLiveKitReconciliation()

	sfu.mu.Lock()
	after := len(sfu.updates)
	sfu.mu.Unlock()
	if after != before {
		t.Fatalf("%d updates for a member who cannot publish", after-before)
	}
}

// The reported path end to end: the target's token is minted, the moderator deafens while the member is
// still in A, and the join into B reads the flag that has not changed since — nothing reaches B's room
// until the sweep.
func TestReconcile_ShouldRepairADeafenMadeBetweenASwitchsTokenAndItsJoin(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	store := newFakeModerationReader()
	svc.SetVoiceModerationReader(store)
	roomB := fixedRoomName("srv1", "ch-b")

	resp, err := svc.GenerateToken(t.Context(), "moved", "moved", "moved", "ch-b")
	if err != nil {
		t.Fatalf("token: %v", err)
	}
	deafen := models.VoiceModeration{ServerDeafened: true}
	store.set("srv1", "moved", deafen)
	svc.applyVoiceModeration(t.Context(), "srv1", "moved", deafen)

	sfu.moveEngine("moved", fixedRoomName("srv1", "ch-a"), roomB)
	sfu.hold(roomB, "moved", tokenClaims(t, resp.Token).Attributes, tokenMicAllowed)
	if err := joinWithoutApp(svc, "moved", "moved", "moved", "", "ch-b", false, false); err != nil {
		t.Fatalf("join: %v", err)
	}
	if got := sfu.heldBy(roomB, "moved").GetAttributes()[serverDeafenedAttribute]; got == "1" {
		t.Fatal("the join wrote the attribute: the race this test is about no longer exists as described")
	}

	svc.sweepLiveKitReconciliation()

	if got := sfu.heldBy(roomB, "moved").GetAttributes()[serverDeafenedAttribute]; got != "1" {
		t.Fatalf("attribute in B after the sweep %q, want \"1\"", got)
	}
}

// A repair read before a moderator's change must not land after it: the repair waits for the moderation
// lock, then writes the session as it is (review 2026-12-13: a lift written by the moderator was
// overwritten by the sweep's older "1" for up to a sweep).
func TestReconcile_ShouldNotOverwriteAModeratorsChangeWithAnOlderRead(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	sfu.hold(roomA, "moved", nil, tokenMicAllowed)
	setSessionFlags(svc, false, true)
	svc.mu.RLock()
	repairs := svc.staleModerationLocked([]heldModeration{{serverID: "srv1", channelID: "ch-a", userID: "moved", sfu: sfuModeration{micAllowed: true}}})
	svc.mu.RUnlock()

	svc.moderationMu.Lock() // a moderator's sync in progress
	done := make(chan struct{})
	go func() {
		svc.repairModeration(repairs)
		close(done)
	}()
	time.Sleep(50 * time.Millisecond)
	sfu.mu.Lock()
	writtenMeanwhile := len(sfu.updates)
	sfu.mu.Unlock()
	setSessionFlags(svc, false, false) // the moderator lifts the deafen
	svc.moderationMu.Unlock()
	<-done

	if writtenMeanwhile != 0 {
		t.Fatalf("the repair wrote %d updates while a moderator's sync held the lock", writtenMeanwhile)
	}
	if got := sfu.heldBy(roomA, "moved").GetAttributes()[serverDeafenedAttribute]; got == "1" {
		t.Fatal("the repair wrote the deafen the moderator had lifted")
	}
}
