package services

import (
	"context"
	"slices"
	"testing"

	"github.com/livekit/protocol/livekit"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/testutil"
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
// still in A, and the join into B reads the flag that has not changed since. The join has the writer
// write B's participant from the session, so the deafen lands without waiting for a sweep.
func TestJoin_ShouldWriteADeafenMadeBetweenASwitchsTokenAndItsJoin(t *testing.T) {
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

	waitFor(t, "the deafen in B", func() bool {
		return sfu.heldBy(roomB, "moved").GetAttributes()[serverDeafenedAttribute] == "1"
	})
}

// A repair found by the sweep is written as the session is when it is written: a moderator's lift after
// the sweep read the room is what lands (review 2026-12-13: the old repair wrote its own earlier read).
func TestReconcile_ShouldWriteTheSessionAsItIsWhenTheRepairIsWritten(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	sfu.hold(roomA, "moved", nil, tokenMicAllowed)
	setSessionFlags(svc, false, true)
	svc.mu.RLock()
	repairs := svc.staleModerationLocked([]heldModeration{{
		serverID: "srv1", channelID: "ch-a", userID: "moved", sfu: sfuModeration{micAllowed: true}, listed: sessionModeration{deafened: true},
	}})
	svc.mu.RUnlock()
	if len(repairs) != 1 || !repairs[0].deafen {
		t.Fatalf("repairs %+v, want the deafen", repairs)
	}

	setSessionFlags(svc, false, false) // the moderator lifts the deafen before the repair is written
	svc.syncParticipants(svc.moderationRepairRefs(repairs))

	if got, ok := sfu.heldBy(roomA, "moved").GetAttributes()[serverDeafenedAttribute]; ok {
		t.Fatalf("the repair wrote %q over the moderator's lift", got)
	}
}

// A moderator's change that lands while the sweep lists the rooms is not a mismatch to repair or report:
// its own write is on the way, and the listing predates it (review 2026-12-13: a false admin-log warning).
func TestReconcile_ShouldLeaveASessionThatChangedWhileTheRoomsWereListed(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	setSessionFlags(svc, false, true) // deafened after the listing, which saw it not deafened

	svc.mu.RLock()
	repairs := svc.staleModerationLocked([]heldModeration{{
		serverID: "srv1", channelID: "ch-a", userID: "moved", sfu: sfuModeration{micAllowed: true}, listed: sessionModeration{},
	}})
	svc.mu.RUnlock()

	if len(repairs) != 0 {
		t.Fatalf("repairs %+v for a change made during the listing", repairs)
	}
}

// Speak taken away between a token and its join: enforcement sees only calls already in voice, so the join
// writes the participant (review 2026-12-13: the join skipped the write when the token's flags matched).
func TestJoin_ShouldWriteASpeakChangeEnforcedBetweenTheTokenAndItsJoin(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomB := fixedRoomName("srv1", "ch-b")

	resp, err := svc.GenerateToken(t.Context(), "joiner", "joiner", "joiner", "ch-b")
	if err != nil {
		t.Fatalf("token: %v", err)
	}
	svc.permResolver.(*testutil.MockChannelPermResolver).ResolveChannelPermissionsFn = func(context.Context, string, string) (models.Permission, error) {
		return models.PermViewChannel | models.PermConnectVoice, nil // no Speak (and no Admin, which implies it)
	}
	svc.EnforceUserVoicePermissions("joiner")

	sfu.mu.Lock()
	sfu.placeLocked("joiner", roomB)
	sfu.mu.Unlock()
	sfu.hold(roomB, "joiner", tokenClaims(t, resp.Token).Attributes, tokenMicAllowed)
	if err := joinWithoutApp(svc, "joiner", "joiner", "joiner", "", "ch-b", false, false); err != nil {
		t.Fatalf("join: %v", err)
	}

	waitFor(t, "the mic taken in B", func() bool {
		return !sfu.heldBy(roomB, "joiner").GetPermission().GetCanPublish()
	})
}
