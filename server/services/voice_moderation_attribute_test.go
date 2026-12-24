package services

import (
	"context"
	"testing"

	"github.com/livekit/protocol/livekit"

	"github.com/akinalp/mqvi/models"
)

// A server deafen reaches the native engines as their participant attribute: in the token they connect
// with, and written to their participant when it changes, so a lift lands while the page sleeps
// (measured 2026-12-12: Android stayed deaf until the app was opened).

func TestToken_ShouldCarryTheServerDeafenAttribute(t *testing.T) {
	tests := []struct {
		name   string
		stored models.VoiceModeration
		want   string
	}{
		{"should mark a server-deafened member", models.VoiceModeration{ServerDeafened: true}, "1"},
		{"should not mark a member who is only muted", models.VoiceModeration{ServerMuted: true}, ""},
		{"should not mark a member with no flag", models.VoiceModeration{}, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			sfu := newHandoverSFU(t)
			svc := moveSvc(t, sfu)
			store := newFakeModerationReader()
			store.set("srv1", "moved", tt.stored)
			svc.SetVoiceModerationReader(store)

			resp, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", "ch-b")
			if err != nil {
				t.Fatalf("token: %v", err)
			}

			if got := tokenClaims(t, resp.Token).Attributes[serverDeafenedAttribute]; got != tt.want {
				t.Fatalf("attribute %q, want %q", got, tt.want)
			}
		})
	}
}

func TestApplyVoiceModeration_ShouldWriteTheDeafenAttributeToTheParticipant(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu) // "moved" is in ch-a, and present in its room
	roomA := fixedRoomName("srv1", "ch-a")

	svc.applyVoiceModeration(context.Background(), "srv1", "moved", models.VoiceModeration{ServerDeafened: true})
	svc.applyVoiceModeration(context.Background(), "srv1", "moved", models.VoiceModeration{})

	sfu.mu.Lock()
	var written []string
	for _, u := range sfu.updates {
		if u.GetRoom() == roomA && u.GetIdentity() == "moved" {
			if v, ok := u.GetAttributes()[serverDeafenedAttribute]; ok {
				written = append(written, v)
			}
		}
	}
	silenced := sfu.silenced[roomIdentity{roomA, "moved"}]
	sfu.mu.Unlock()

	if len(written) != 2 || written[0] != "1" || written[1] != "" {
		t.Fatalf("attribute writes %q, want [\"1\" \"\"] (set, then cleared)", written)
	}
	if silenced {
		t.Fatal("an attribute update took the speaking right away")
	}
}

// A mute and a deafen made together reach the SFU as one update: one round trip under the moderation
// lock, and the two land at once.
func TestApplyVoiceModeration_ShouldSendMuteAndDeafenAsOneUpdate(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")

	svc.applyVoiceModeration(context.Background(), "srv1", "moved", models.VoiceModeration{ServerMuted: true, ServerDeafened: true})

	sfu.mu.Lock()
	var mine []*livekit.UpdateParticipantRequest
	for _, u := range sfu.updates {
		if u.GetRoom() == roomA && u.GetIdentity() == "moved" {
			mine = append(mine, u)
		}
	}
	sfu.mu.Unlock()

	if len(mine) != 1 {
		t.Fatalf("%d updates, want one", len(mine))
	}
	if mine[0].GetPermission() == nil || mine[0].GetAttributes()[serverDeafenedAttribute] != "1" {
		t.Fatalf("the update carries permission=%v attributes=%v, want both", mine[0].GetPermission(), mine[0].GetAttributes())
	}
}
