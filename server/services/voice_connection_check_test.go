package services

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/livekit/protocol/livekit"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/testutil"
)

// Every connection is checked against what it should hold: by the reconciliation sweep, the join webhook
// and the join itself. A server mute or deafen made between a channel switch's token and its join went to
// the room being left (reported 2026-12-13); a Speak change between a token and its connection, or a
// write that landed on the connection a takeover replaced, left the connection with its token's rights
// (review 2026-12-13). "moved" is in ch-a; its session's flags are set as a join reading them would, and
// its Speak in ch-a is in the ledger from its join's write.

func setSessionFlags(svc *voiceService, muted, deafened bool) {
	svc.mu.Lock()
	defer svc.mu.Unlock()
	svc.states["moved"].IsServerMuted = muted
	svc.states["moved"].IsServerDeafened = deafened
}

var (
	tokenMicAllowed  = &livekit.ParticipantPermission{CanSubscribe: true, CanPublish: true}
	tokenMicWithheld = &livekit.ParticipantPermission{CanSubscribe: true, CanPublish: true, CanPublishSources: channelPublishPermission(true, models.PermAll).CanPublishSources}
)

// knowSpeak puts userID's Speak in channelID in the ledger, as a fresh read would.
func knowSpeak(svc *voiceService, userID, channelID string, canSpeak bool) {
	var perms models.Permission
	if canSpeak {
		perms = models.PermAll
	}
	svc.speaks.record("srv1", channelID, userID, perms, svc.speaks.stamp("srv1", channelID, userID))
}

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

// A member who may not speak and cannot publish holds what they should: nothing to write, sweep after sweep.
func TestReconcile_ShouldLeaveAMemberWithoutSpeakAlone(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	sfu.hold(roomA, "moved", nil, &livekit.ParticipantPermission{CanSubscribe: true})
	setSessionFlags(svc, true, false)
	knowSpeak(svc, "moved", "ch-a", false)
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
	refs := svc.staleConnectionsLocked([]connectionCheck{{
		serverID: "srv1", channelID: "ch-a", userID: "moved", info: sfu.heldBy(roomA, "moved"), listed: models.VoiceModeration{ServerDeafened: true},
	}})
	svc.mu.RUnlock()
	if len(refs) != 1 {
		t.Fatalf("refs %+v, want the deafened member", refs)
	}

	setSessionFlags(svc, false, false) // the moderator lifts the deafen before the repair is written
	svc.syncParticipants(refs)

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
	refs := svc.staleConnectionsLocked([]connectionCheck{{
		serverID: "srv1", channelID: "ch-a", userID: "moved",
		info: &livekit.ParticipantInfo{Identity: "moved", Permission: tokenMicAllowed}, listed: models.VoiceModeration{},
	}})
	svc.mu.RUnlock()

	if len(refs) != 0 {
		t.Fatalf("refs %+v for a change made during the listing", refs)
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

// noSpeak makes the permission resolver answer without Speak (and without Admin, which implies it).
func noSpeak(svc *voiceService) {
	svc.permResolver.(*testutil.MockChannelPermResolver).ResolveChannelPermissionsFn = func(context.Context, string, string) (models.Permission, error) {
		return models.PermViewChannel | models.PermConnectVoice, nil
	}
}

func updateCount(sfu *handoverSFU) int {
	sfu.mu.Lock()
	defer sfu.mu.Unlock()
	return len(sfu.updates)
}

// The reviewed takeover: Speak taken away between the phone's token and its connection, the enforcement's
// write landing on the desktop's connection that the phone's replaces. The phone's connection holds its
// token's rights until its join webhook has it written (review 2026-12-13).
func TestJoinWebhook_ShouldWriteAConnectionMadeOnATokenFromBeforeASpeakChange(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	noSpeak(svc)
	svc.speaks.bumpUser("moved")
	knowSpeak(svc, "moved", "ch-a", false) // enforcement's read after the change
	sfu.hold(roomA, "moved", nil, tokenMicAllowed)

	svc.CheckJoinedParticipant("srv1", "ch-a", roomA, sfu.heldBy(roomA, "moved"), 1)

	waitFor(t, "the mic taken", func() bool { return !sfu.heldBy(roomA, "moved").GetPermission().GetCanPublish() })
}

func TestJoinWebhook_ShouldWriteNothingForAConnectionThatHoldsItsRights(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	sfu.hold(roomA, "moved", nil, tokenMicAllowed)

	svc.CheckJoinedParticipant("srv1", "ch-a", roomA, sfu.heldBy(roomA, "moved"), 1)
	svc.participants.waitIdle(t)

	if n := updateCount(sfu); n != 0 {
		t.Fatalf("%d updates for a connection holding its rights", n)
	}
}

// A channel switch's connection arrives while the session is still in the room being left: it is the
// join, and nothing silences it — not the check, not a writer pass for its room (review 2026-12-13: the
// writer's "in voice elsewhere" took every such connection for a leftover).
func TestJoinWebhook_ShouldLeaveASwitchsConnectionItsSpeakingRight(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomB := fixedRoomName("srv1", "ch-b")
	if _, err := svc.GenerateToken(t.Context(), "moved", "moved", "moved", "ch-b"); err != nil {
		t.Fatalf("token: %v", err)
	}
	sfu.mu.Lock()
	sfu.placeLocked("moved", roomB)
	sfu.mu.Unlock()
	sfu.hold(roomB, "moved", nil, tokenMicAllowed)

	svc.CheckJoinedParticipant("srv1", "ch-b", roomB, sfu.heldBy(roomB, "moved"), 1)
	svc.participants.SyncWait(t.Context(), "srv1", "ch-b", "moved")

	if p := sfu.heldBy(roomB, "moved").GetPermission(); !micAllowedBy(p) {
		t.Fatalf("permission in B %v: the switch's connection was silenced", p)
	}
}

func TestJoinWebhook_ShouldIgnoreARoomTheChannelLeft(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	svc.roomNamesMu.Lock()
	svc.roomNames["ch-a"] = roomA
	svc.roomNamesMu.Unlock()
	knowSpeak(svc, "moved", "ch-a", false)

	svc.CheckJoinedParticipant("srv1", "ch-a", roomA+":retired", &livekit.ParticipantInfo{Identity: "moved", Permission: tokenMicAllowed}, 1)
	svc.participants.waitIdle(t)

	if n := updateCount(sfu); n != 0 {
		t.Fatalf("%d updates for a connection in a room the channel left", n)
	}
}

// The sweep checks Speak too: a connection still able to speak after Speak was taken (review 2026-12-13:
// the sweep compared only the server mute, so nothing ever repaired this).
func TestReconcile_ShouldTakeTheMicFromAConnectionWithoutSpeak(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	noSpeak(svc)
	svc.speaks.bumpUser("moved")
	knowSpeak(svc, "moved", "ch-a", false)
	sfu.hold(roomA, "moved", nil, tokenMicAllowed)

	svc.sweepLiveKitReconciliation()

	if p := sfu.heldBy(roomA, "moved").GetPermission(); p.GetCanPublish() {
		t.Fatalf("permission after the sweep %v: the member without Speak can still speak", p)
	}
}

// A connection left listening only (a move courier's write landing after the user's own return) gets its
// speaking right back from the sweep.
func TestReconcile_ShouldGiveTheMicBackToAConnectionLeftListeningOnly(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	sfu.hold(roomA, "moved", nil, &livekit.ParticipantPermission{CanSubscribe: true})

	svc.sweepLiveKitReconciliation()

	if p := sfu.heldBy(roomA, "moved").GetPermission(); !micAllowedBy(p) {
		t.Fatalf("permission after the sweep %v: the member stays unable to speak", p)
	}
}

// A connection with neither a session nor a token in its room (a saved token used without a join) is
// written once, not every sweep: what it should hold depends on the stored moderation, read by the writer.
func TestReconcile_ShouldWriteAConnectionWithoutSessionOrTokenOnce(t *testing.T) {
	s, sfu := intruderHarness(t, connectPerms("member", "guest"), "guest")
	knowSpeak(s, "member", "ch1", false)
	sfu.mu.Lock()
	sfu.perms = map[string]*livekit.ParticipantPermission{"member": {CanSubscribe: true}, "guest": {CanSubscribe: true, CanPublish: true}}
	sfu.mu.Unlock()

	s.sweepLiveKitReconciliation()
	s.sweepLiveKitReconciliation()

	guest := 0
	for _, u := range sfu.permissionUpdates() {
		if u.GetIdentity() == "guest" {
			guest++
		}
	}
	if guest != 1 {
		t.Fatalf("%d writes for the guest's connection, want 1", guest)
	}
}

// A same-channel rejoin on a token minted before a Speak change writes the participant, as a new join does
// (review 2026-12-13: only the new-join branch looked at the token).
func TestJoin_ShouldWriteASameChannelRejoinOnATokenFromBeforeASpeakChange(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	if _, err := svc.GenerateToken(t.Context(), "moved", "moved", "moved", "ch-a"); err != nil {
		t.Fatalf("token: %v", err)
	}
	noSpeak(svc)
	svc.speaks.bumpUser("moved")
	sfu.hold(roomA, "moved", nil, tokenMicAllowed)

	if err := joinWithoutApp(svc, "moved", "moved", "moved", "", "ch-a", false, false); err != nil {
		t.Fatalf("rejoin: %v", err)
	}

	waitFor(t, "the mic taken", func() bool { return !sfu.heldBy(roomA, "moved").GetPermission().GetCanPublish() })
}

// A reconnect on the connection it has (no token) writes nothing: that connection was checked already.
func TestJoin_ShouldWriteNothingForASameChannelRejoinWithoutAToken(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)

	if err := joinWithoutApp(svc, "moved", "moved", "moved", "", "ch-a", false, false); err != nil {
		t.Fatalf("rejoin: %v", err)
	}
	svc.participants.waitIdle(t)

	if n := updateCount(sfu); n != 0 {
		t.Fatalf("%d updates for a reconnect without a token", n)
	}
}

func TestJoinPending_ShouldCountOnlyATokenMintedToGoFromWhereTheCallIs(t *testing.T) {
	tests := []struct {
		name        string
		callIn      string // "" not in voice
		tokenFor    string
		mintedFrom  string
		wantJoining bool
	}{
		{"a switch", "A", "B", "A", true},
		{"a refresh in A, then moved to B", "B", "A", "A", false},
		{"a switch a move overtook", "C", "B", "A", false},
		{"back to A after a move", "B", "A", "B", true},
		{"a courier's target token, then a newer move", "U", "T", "T", false},
		{"not in voice", "", "X", "", true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s := &voiceService{states: map[string]*models.VoiceState{}, pendingJoins: map[string]map[string]pendingJoin{
				tc.tokenFor: {"u": {deadline: time.Now().Add(time.Minute), fromChannel: tc.mintedFrom, token: &joinToken{}}},
			}}
			if tc.callIn != "" {
				s.states["u"] = &models.VoiceState{UserID: "u", ChannelID: tc.callIn}
			}

			if got := s.joinPendingLocked(tc.tokenFor, "u"); got != tc.wantJoining {
				t.Fatalf("joining = %v, want %v", got, tc.wantJoining)
			}
		})
	}
}

func TestTakeJoinToken_ShouldAskForAWriteOnlyWhenTheTokenMayNotCarryTheSession(t *testing.T) {
	flags := models.VoiceModeration{ServerMuted: true}
	tests := []struct {
		name         string
		token        *joinToken
		bump         bool
		withoutToken bool
		want         bool
	}{
		{"carries it", &joinToken{moderation: flags}, false, true, false},
		{"other flags", &joinToken{moderation: models.VoiceModeration{}}, false, false, true},
		{"a permission change since", &joinToken{moderation: flags}, true, false, true},
		{"no token, new join", nil, false, true, true},
		{"no token, reconnect", nil, false, false, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s := &voiceService{speaks: newSpeakLedger(), pendingJoins: map[string]map[string]pendingJoin{}}
			if tc.token != nil {
				s.pendingJoins["ch"] = map[string]pendingJoin{"u": {deadline: time.Now().Add(time.Minute), token: tc.token}}
			}
			if tc.bump {
				s.speaks.bumpChannel("ch")
			}

			if got := s.takeJoinTokenLocked("srv", "ch", "u", flags, tc.withoutToken); got != tc.want {
				t.Fatalf("write = %v, want %v", got, tc.want)
			}
			if _, left := s.pendingJoins["ch"]["u"]; left {
				t.Fatal("the marker was not dropped")
			}
		})
	}
}

func TestReportMissingWebhooks_ShouldLogTheInstance(t *testing.T) {
	cap := &captureLogger{}
	s := &voiceService{appLogger: cap, webhooks: newWebhookWatch()}
	now := time.Unix(10_000, 0)
	aged := now.Add(-webhookDeliveryGrace - time.Minute).Unix()
	s.reportMissingWebhooks(map[string]webhookJoins{"lk1": {newest: 100}}, now)

	s.reportMissingWebhooks(map[string]webhookJoins{"lk1": {newest: aged, newestAged: aged}}, now)

	if len(cap.entries) != 1 || cap.entries[0].level != models.LogLevelError || cap.entries[0].metadata["instance_id"] != "lk1" {
		t.Fatalf("logged %+v, want one error naming lk1", cap.entries)
	}
}

// Two enforcements overlapping: a long server-wide one read the member's Speak before a channel's Speak
// was taken, and its request reaches the writer after the channel's write. The older read must not land
// (review 2026-12-13: the handed-over basis was used unchecked and gave the speaking right back).
func TestEnforce_ShouldNotLetAnOlderSpeakReadLandAfterANewerWrite(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	sfu.hold(roomA, "moved", nil, tokenMicAllowed)
	older := speakBasis("srv1", models.PermAll, svc.speaks.stamp("srv1", "ch-a", "moved")) // the server-wide loop's read

	noSpeak(svc)
	svc.EnforceChannelVoicePermissions("ch-a") // the channel's change, written at once
	svc.participants.SyncAllWait(t.Context(), []participantRef{{serverID: "srv1", channelID: "ch-a", identity: "moved", basis: &older}})

	if p := sfu.heldBy(roomA, "moved").GetPermission(); p.GetCanPublish() {
		t.Fatalf("permission %v: the older read gave the speaking right back", p)
	}
}

func TestChannelVideoRevocationPreservesOtherSources(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	room := fixedRoomName("srv1", "ch-a")
	sfu.hold(room, "moved", nil, tokenMicAllowed)
	old := speakBasis("srv1", models.PermAll, svc.speaks.stamp("srv1", "ch-a", "moved"))
	svc.permResolver.(*testutil.MockChannelPermResolver).ResolveChannelPermissionsFn = func(context.Context, string, string) (models.Permission, error) {
		return models.PermViewChannel | models.PermConnectVoice | models.PermSpeak, nil
	}
	svc.EnforceChannelVoicePermissions("ch-a")
	svc.participants.SyncAllWait(t.Context(), []participantRef{{serverID: "srv1", channelID: "ch-a", identity: "moved", basis: &old}})
	p := sfu.heldBy(room, "moved").GetPermission()
	if !micAllowedBy(p) || !allowsSource(p, livekit.TrackSource_SCREEN_SHARE) || allowsSource(p, livekit.TrackSource_CAMERA) {
		t.Fatalf("unexpected sources after revocation: %v", p)
	}
}
