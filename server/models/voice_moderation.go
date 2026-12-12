package models

// VoiceModeration is a member's server mute and server deafen in one server. They hold until a
// moderator lifts them, across leaving, rejoining, moves and restarts. The zero value is neither.
type VoiceModeration struct {
	ServerMuted    bool `json:"server_muted"`
	ServerDeafened bool `json:"server_deafened"`
}

// Any reports whether at least one flag is set.
func (m VoiceModeration) Any() bool {
	return m.ServerMuted || m.ServerDeafened
}

// VoiceModerationChange names the flags a moderator sets; a nil field is left as it is.
type VoiceModerationChange struct {
	ServerMuted    *bool `json:"server_muted,omitempty"`
	ServerDeafened *bool `json:"server_deafened,omitempty"`
}

// IsEmpty reports whether the change sets nothing.
func (c VoiceModerationChange) IsEmpty() bool {
	return c.ServerMuted == nil && c.ServerDeafened == nil
}
