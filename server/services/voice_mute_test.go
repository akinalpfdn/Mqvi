package services

import (
	"testing"

	"github.com/akinalp/mqvi/models"

	livekit "github.com/livekit/protocol/livekit"
)

func containsSource(sources []livekit.TrackSource, target livekit.TrackSource) bool {
	for _, s := range sources {
		if s == target {
			return true
		}
	}
	return false
}

// S4 (Phase 45): server-mute is enforced at the SFU by revoking only the microphone
// publish source. channelPublishPermission is the pure core of that enforcement.
func TestBuildServerMutePermission(t *testing.T) {
	// Muted speaker: mic excluded, other sources still publishable, subscribe stays on.
	p := channelPublishPermission(true, models.PermAll)
	if !p.CanSubscribe {
		t.Error("subscribe must stay enabled (server-deafen is client-side, not SFU-enforced)")
	}
	if !p.CanPublish {
		t.Error("a muted speaker keeps publish for non-mic sources")
	}
	if len(p.CanPublishSources) == 0 {
		t.Fatal("a muted speaker must get an explicit source allow-list")
	}
	if containsSource(p.CanPublishSources, livekit.TrackSource_MICROPHONE) {
		t.Error("microphone must NOT be publishable when server-muted")
	}
	if !containsSource(p.CanPublishSources, livekit.TrackSource_SCREEN_SHARE) {
		t.Error("screen share must stay publishable while server-muted (audio-only mute)")
	}

	// Unmuted speaker: restore microphone without changing other grants.
	p = channelPublishPermission(false, models.PermAll)
	if !micAllowedBy(p) || !allowsSource(p, livekit.TrackSource_CAMERA) {
		t.Error("unmute must restore the microphone and preserve video")
	}
	if !p.CanPublish {
		t.Error("an unmuted speaker can publish")
	}

	// Muted non-speaker: no publish at all, and NO source allow-list (which would
	// otherwise supersede CanPublish and grant camera/screen share — an escalation).
	p = channelPublishPermission(true, 0)
	if p.CanPublish {
		t.Error("a non-speaker must not be granted publish")
	}
	if len(p.CanPublishSources) != 0 {
		t.Error("a non-speaker must not get a source allow-list (would grant publish)")
	}

	// Unmuted non-speaker: still cannot publish.
	p = channelPublishPermission(false, 0)
	if p.CanPublish {
		t.Error("a non-speaker must not be granted publish on unmute")
	}
}
