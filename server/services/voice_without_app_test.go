package services

import "github.com/akinalp/mqvi/ws"

// What a client that binds no call to an app sends: one released before voice ownership, or a
// connection without voice_ownership=1. Its voice messages reach the service with an empty app.

func joinWithoutApp(svc VoiceService, userID, username, displayName, avatarURL, channelID string, isMuted, isDeafened bool) error {
	return svc.JoinVoice(ws.VoiceJoin{
		UserID: userID, Username: username, DisplayName: displayName, AvatarURL: avatarURL,
		ChannelID: channelID, IsMuted: isMuted, IsDeafened: isDeafened,
	})
}

func leaveWithoutApp(svc VoiceService, userID string) error {
	svc.LeaveVoice(ws.VoiceLeave{UserID: userID})
	return nil
}

func updateWithoutApp(svc VoiceService, userID string, isMuted, isDeafened, isStreaming *bool, shareQuality *string) error {
	return svc.UpdateStateFrom(userID, "", ws.VoiceStateUpdateRequestData{IsMuted: isMuted, IsDeafened: isDeafened, IsStreaming: isStreaming, ShareQuality: shareQuality})
}
