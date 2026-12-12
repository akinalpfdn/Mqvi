package services

import (
	"testing"

	"github.com/akinalp/mqvi/models"
)

// S3 (Phase 46): a participant who loses ConnectVoice must be disconnected when the
// enforcement runs (channel-override path shown; server/user paths share the same core).
func TestEnforceChannelVoicePermissions_DisconnectsOnConnectVoiceLost(t *testing.T) {
	svc, _ := newTimerTestVoiceService(nil, 0) // resolver returns 0 perms → no ConnectVoice
	svc.states["u1"] = &models.VoiceState{UserID: "u1", ChannelID: "ch1", ServerID: "srv1"}

	svc.EnforceChannelVoicePermissions("ch1")

	if svc.GetUserVoiceState("u1") != nil {
		t.Fatal("a participant that lost ConnectVoice must be disconnected")
	}
}

// A participant who retains ConnectVoice must NOT be disconnected (only their publish is
// re-asserted, which the honest client already mirrors).
func TestEnforceChannelVoicePermissions_KeepsUserWithConnectVoice(t *testing.T) {
	svc, _ := newTimerTestVoiceService(nil, models.PermViewChannel|models.PermConnectVoice) // has ConnectVoice, no Speak
	svc.states["u1"] = &models.VoiceState{UserID: "u1", ChannelID: "ch1", ServerID: "srv1"}

	svc.EnforceChannelVoicePermissions("ch1")

	if svc.GetUserVoiceState("u1") == nil {
		t.Fatal("a participant that retains ConnectVoice must not be disconnected")
	}
}

// Only participants of the targeted channel are enforced — an unaffected channel's users
// stay, even when they'd fail the same permission check.
func TestEnforceChannelVoicePermissions_LeavesOtherChannelsAlone(t *testing.T) {
	svc, _ := newTimerTestVoiceService(nil, 0) // everyone would fail ConnectVoice
	svc.states["u1"] = &models.VoiceState{UserID: "u1", ChannelID: "ch1", ServerID: "srv1"}
	svc.states["u2"] = &models.VoiceState{UserID: "u2", ChannelID: "ch2", ServerID: "srv1"}

	svc.EnforceChannelVoicePermissions("ch1")

	if svc.GetUserVoiceState("u1") != nil {
		t.Error("ch1 participant should be disconnected")
	}
	if svc.GetUserVoiceState("u2") == nil {
		t.Error("ch2 participant must be untouched by a ch1 enforcement")
	}
}

// The user-scoped entry point is a no-op when the user isn't in voice.
func TestEnforceUserVoicePermissions_NoopWhenNotInVoice(t *testing.T) {
	svc, broadcasts := newTimerTestVoiceService(nil, 0)

	svc.EnforceUserVoicePermissions("ghost")

	if len(*broadcasts) != 0 {
		t.Fatalf("no broadcasts expected for a user not in voice, got %d", len(*broadcasts))
	}
}

// The user-scoped entry point disconnects the one affected user.
func TestEnforceUserVoicePermissions_DisconnectsAffectedUser(t *testing.T) {
	svc, _ := newTimerTestVoiceService(nil, 0)
	svc.states["u1"] = &models.VoiceState{UserID: "u1", ChannelID: "ch1", ServerID: "srv1"}

	svc.EnforceUserVoicePermissions("u1")

	if svc.GetUserVoiceState("u1") != nil {
		t.Fatal("the user that lost ConnectVoice must be disconnected")
	}
}

// The enforce path writes only for a user still in the channel it enumerated; the permission itself is
// built by the participant writer from the session at the moment of writing (a server mute applied
// mid-enforcement holds: TestParticipantWriter_ShouldWriteTheDesireReadAtWriteTime).
func TestStillInChannel_ReadsTheLiveSession(t *testing.T) {
	svc, _ := newTimerTestVoiceService(nil, 0)
	svc.states["u1"] = &models.VoiceState{UserID: "u1", ChannelID: "ch1", ServerID: "srv1"}

	if !svc.stillInChannel("u1", "ch1") {
		t.Fatal("a user in ch1 must be reported in ch1")
	}
	svc.states["u1"].ChannelID = "ch2" // moved since the snapshot
	if svc.stillInChannel("u1", "ch1") {
		t.Fatal("a user who moved must not be written in the old channel")
	}
	if svc.stillInChannel("ghost", "ch1") {
		t.Fatal("a user not in voice must not be written")
	}
}

// Losing sight of the channel is losing the right to be in it, ConnectVoice or not.
func TestEnforceChannelVoicePermissions_DisconnectsOnViewChannelLost(t *testing.T) {
	svc, _ := newTimerTestVoiceService(nil, models.PermConnectVoice|models.PermSpeak)
	svc.states["u1"] = &models.VoiceState{UserID: "u1", ChannelID: "ch1", ServerID: "srv1"}

	svc.EnforceChannelVoicePermissions("ch1")

	if svc.GetUserVoiceState("u1") != nil {
		t.Fatal("a participant who can no longer see the channel must be disconnected")
	}
}

// Someone moved into a channel they lack access to was put there on purpose; an unrelated
// permission change must not take them out.
func TestEnforceChannelVoicePermissions_KeepsAMovedInParticipant(t *testing.T) {
	svc, _ := newTimerTestVoiceService(nil, 0)
	svc.states["u1"] = &models.VoiceState{UserID: "u1", ChannelID: "ch1", ServerID: "srv1", MovedIn: true}

	svc.EnforceChannelVoicePermissions("ch1")

	if svc.GetUserVoiceState("u1") == nil {
		t.Fatal("a moved-in participant was disconnected by an unrelated permission change")
	}
}
