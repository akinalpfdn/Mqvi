package services

import (
	"log"
	"slices"
	"strconv"

	"github.com/livekit/protocol/livekit"

	"github.com/akinalp/mqvi/models"
)

// A server mute or deafen reaches the SFU in two ways: in the token the client connects with, and as a
// participant update when a moderator changes it. A change between the two is lost: a member switching
// channels has a target token minted before the change, while the update goes to the room they are
// leaving, and the join that lands in the target reads a flag that did not change since, so nothing is
// written there. The session says muted or deafened, the SFU lets the member speak or hear. A write that
// fails its retries is lost the same way. The reconciliation sweep compares the two and writes the
// session's flags where they differ.

// sfuModeration is what a participant holds at the SFU of a server mute and deafen.
type sfuModeration struct {
	deafened    bool // serverDeafenedAttribute is "1"
	micAllowed  bool // may publish the microphone
	micWithheld bool // may publish, but not the microphone: a server mute's allow-list
}

func sfuModerationOf(p *livekit.ParticipantInfo) sfuModeration {
	perm := p.GetPermission()
	sources := perm.GetCanPublishSources()
	// An empty source list allows every source.
	mic := len(sources) == 0 || slices.Contains(sources, livekit.TrackSource_MICROPHONE)
	return sfuModeration{
		deafened:    p.GetAttributes()[serverDeafenedAttribute] == "1",
		micAllowed:  perm.GetCanPublish() && mic,
		micWithheld: perm.GetCanPublish() && !mic,
	}
}

// sessionModeration is a session's server mute and deafen.
type sessionModeration struct{ muted, deafened bool }

// heldModeration is a member's participant in the room of the channel their session is in, with the
// session's flags as they were when the room was listed.
type heldModeration struct {
	serverID  string
	channelID string
	userID    string
	sfu       sfuModeration
	listed    sessionModeration
}

// moderationRepair is a participant whose server mute (mute) or deafen (deafen) at the SFU is not the
// session's.
type moderationRepair struct {
	serverID  string
	channelID string
	userID    string
	mute      bool
	deafen    bool
}

// staleModerationLocked returns the members whose SFU state differs from their session's flags. A
// member without Speak can publish nothing, which is no mismatch either way. A session whose flags
// changed while the rooms were listed is left out: that change has its own write on the way, and the
// listing predates it. Caller holds s.mu.
func (s *voiceService) staleModerationLocked(held []heldModeration) []moderationRepair {
	var repairs []moderationRepair
	for _, h := range held {
		st, ok := s.states[h.userID]
		if !ok || st.ChannelID != h.channelID ||
			(sessionModeration{muted: st.IsServerMuted, deafened: st.IsServerDeafened}) != h.listed {
			continue
		}
		mute := (st.IsServerMuted && h.sfu.micAllowed) || (!st.IsServerMuted && h.sfu.micWithheld)
		deafen := st.IsServerDeafened != h.sfu.deafened
		if mute || deafen {
			repairs = append(repairs, moderationRepair{
				serverID: h.serverID, channelID: h.channelID, userID: h.userID, mute: mute, deafen: deafen,
			})
		}
	}
	return repairs
}

// moderationRepairRefs logs each repair and names its participant for the writer, which writes the
// session's flags as they are when it writes.
func (s *voiceService) moderationRepairRefs(repairs []moderationRepair) []participantRef {
	refs := make([]participantRef, 0, len(repairs))
	for _, r := range repairs {
		log.Printf("[voice] livekit reconcile: moderation repaired user=%s channel=%s mute=%t deafen=%t", r.userID, r.channelID, r.mute, r.deafen)
		s.logWarn(models.LogCategoryVoice, &r.userID, "livekit reconcile: server mute or deafen not at the SFU, written again", map[string]string{
			"channel_id": r.channelID, "mute": strconv.FormatBool(r.mute), "deafen": strconv.FormatBool(r.deafen),
		})
		refs = append(refs, participantRef{serverID: r.serverID, channelID: r.channelID, identity: r.userID})
	}
	return refs
}
