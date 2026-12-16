package services

import (
	"context"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/ws"
)

type SoundboardHub interface {
	ws.Broadcaster
	SendToSocket(userID, socketID string, event ws.Event)
}

type CallSoundRequest struct {
	ServerID, SoundID                 string
	Permissions                       models.Permission
	UserID, Username                  string
	CallID, InstanceID, AuthSessionID string
}

type callListener struct{ userID, socketID string }

type CallSoundRouter interface {
	callListeners(userID, callID, app, sid string) ([2]callListener, error)
}

// Snapshot both owners after database work. A reconnect may change the socket
// without changing the app, but must never widen delivery to the whole account.
func (s *p2pCallService) callListeners(userID, callID, app, sid string) ([2]callListener, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	c := s.mediaOwnerLocked(userID, callID, app, sid)
	if c == nil || c.CallerSessionID == "" || c.ReceiverSessionID == "" {
		return [2]callListener{}, pkg.ErrForbidden
	}
	return [2]callListener{{c.CallerID, c.CallerSessionID}, {c.ReceiverID, c.ReceiverSessionID}}, nil
}

func (s *soundboardService) PlayInCall(ctx context.Context, req CallSoundRequest) error {
	// The route loads fresh roles for the source server. There is no
	// destination channel whose overrides could authorize playback in a DM.
	if !req.Permissions.Has(models.PermUseSoundboard) {
		return pkg.ErrForbidden
	}
	sound, err := s.repo.GetByID(ctx, req.SoundID)
	if err != nil {
		return err
	}
	if sound.ServerID != req.ServerID {
		return pkg.ErrForbidden
	}
	listeners, err := s.calls.callListeners(req.UserID, req.CallID, req.InstanceID, req.AuthSessionID)
	if err != nil {
		return err
	}
	for _, listener := range listeners {
		s.hub.SendToSocket(listener.userID, listener.socketID, ws.Event{
			Op: ws.OpSoundboardPlay,
			Data: models.SoundboardPlayEvent{
				CallID: req.CallID, SoundID: sound.ID, SoundName: sound.Name,
				SoundURL: s.urlSigner.SignURL(sound.FileURL), UserID: req.UserID, Username: req.Username,
				ServerID: req.ServerID,
			},
		})
	}
	return nil
}
