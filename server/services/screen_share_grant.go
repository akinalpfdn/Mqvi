package services

import (
	"fmt"
	"time"

	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/livekit"
)

// screenShareIdentity is the separate participant a user's screen share joins as.
// SplitParticipantIdentity is its inverse.
func screenShareIdentity(userID string) string { return userID + "_ss" }

// screenShareSources is everything the "_ss" sub-participant may publish. The desktop helper, iOS
// broadcast extension and Android MediaProjection paths all publish only SCREEN_SHARE.
func screenShareSources() []livekit.TrackSource {
	return []livekit.TrackSource{livekit.TrackSource_SCREEN_SHARE, livekit.TrackSource_SCREEN_SHARE_AUDIO}
}

// signScreenShareToken signs the one grant a share gets, in a channel or a call: publish the screen
// and its audio, nothing else. A microphone here would be a second voice that skips Speak and
// server-mute on the main connection.
func signScreenShareToken(room *roomCredentials, roomName, userID, name string, attributes map[string]string) (string, error) {
	yes, no := true, false
	grant := &auth.VideoGrant{
		RoomJoin:       true,
		Room:           roomName,
		CanPublish:     &yes,
		CanSubscribe:   &no,
		CanPublishData: &no,
	}
	grant.SetCanPublishSources(screenShareSources())
	at := auth.NewAccessToken(room.APIKey, room.APISecret).
		AddGrant(grant).
		SetIdentity(screenShareIdentity(userID)).
		SetName(name).
		SetValidFor(4 * time.Hour)
	if len(attributes) > 0 {
		at.SetAttributes(attributes)
	}
	token, err := at.ToJWT()
	if err != nil {
		return "", fmt.Errorf("sign screen share token: %w", err)
	}
	return token, nil
}
