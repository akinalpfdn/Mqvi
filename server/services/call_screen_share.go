package services

import (
	"context"
	"errors"
	"fmt"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
)

// ScreenShareTokenForCall grants the app holding the call a second connection that only publishes
// the screen. ErrConflict means the call has no media room for it yet: ask again after the call's
// own connection is up. Refusals are logged like the channel ones, a working share is silent.
func (s *P2PCallService) ScreenShareTokenForCall(ctx context.Context, userID, callID, app, sid string) (*models.CallMediaToken, error) {
	grant, err := s.callShareGrant(ctx, userID, callID, app, sid)
	if err != nil && ctx.Err() == nil {
		s.logShareRefusal(userID, callID, err)
	}
	return grant, err
}

func (s *P2PCallService) callShareGrant(ctx context.Context, userID, callID, app, sid string) (*models.CallMediaToken, error) {
	if s.rooms == nil {
		return nil, pkg.ErrForbidden
	}
	s.mu.RLock()
	if s.groups != nil {
		if c := s.groups.byID[callID]; c != nil {
			s.mu.RUnlock()
			return s.groups.shareToken(ctx, c, userID, app, sid)
		}
	}
	call := s.mediaOwnerLocked(userID, callID, app, sid)
	if call == nil {
		s.mu.RUnlock()
		return nil, pkg.ErrForbidden
	}
	instance := call.MediaInstanceID
	s.mu.RUnlock()
	// Follow the call's binding. Choosing an instance here could split the call.
	if instance == "" {
		return nil, pkg.ErrConflict
	}
	grant, err := s.signCallShare(ctx, instance, callRoomNameFor(callID), userID)
	if err != nil {
		return nil, err
	}
	for {
		s.mu.RLock()
		owner, removal := s.mediaOwnerLocked(userID, callID, app, sid), s.shareRemovals[graceKey(callID, userID)]
		s.mu.RUnlock()
		if owner != call {
			return nil, pkg.ErrForbidden
		}
		if removal == nil {
			return grant, nil
		}
		// The share of the device this call moved from is still on its way out, under the same identity.
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-removal:
		}
	}
}

func (s *P2PCallService) signCallShare(ctx context.Context, instance, room, userID string) (*models.CallMediaToken, error) {
	creds, err := s.rooms.resolve(ctx, instance)
	if err != nil {
		return nil, fmt.Errorf("resolve call share room: %w", err)
	}
	token, err := signScreenShareToken(creds, room, userID, "", nil)
	if err != nil {
		return nil, err
	}
	return &models.CallMediaToken{URL: creds.URL, Token: token, E2EEEnabled: false}, nil
}

// shareToken requires the peer's own grant for the current room. A leaver is removed only from a room
// they hold a grant for, so a share admitted earlier could outlive its owner.
func (g *GroupCalls) shareToken(ctx context.Context, c *groupCall, user, app, sid string) (*models.CallMediaToken, error) {
	s := g.calls
	s.mu.RLock()
	p := c.owner(user, app, sid)
	room, instance := c.roomID, c.instance
	ready := p != nil && p.grantedRoom == room
	s.mu.RUnlock()
	if p == nil {
		return nil, pkg.ErrForbidden
	}
	if !ready {
		return nil, pkg.ErrConflict
	}
	members, err := repository.GroupCallRoster(ctx, g.db, c.group, c.caller, user)
	if err != nil {
		return nil, fmt.Errorf("read group call roster: %w", err)
	}
	if members[user].Membership != p.member {
		return nil, pkg.ErrForbidden
	}
	grant, err := s.signCallShare(ctx, instance, callRoomNameFor(room), user)
	if err != nil {
		return nil, err
	}
	for {
		s.mu.Lock()
		if g.byID[c.id] != c || c.owner(user, app, sid) != p {
			s.mu.Unlock()
			return nil, pkg.ErrForbidden
		}
		if c.roomID != room {
			s.mu.Unlock()
			return nil, pkg.ErrConflict
		}
		d := c.departures[user]
		if d == nil || !d.pending {
			p.sharedRoom = room
			s.mu.Unlock()
			return grant, nil
		}
		s.mu.Unlock()
		// A removal still on its way would take the new share with it.
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-d.done:
		}
	}
}

func (s *P2PCallService) logShareRefusal(userID, callID string, err error) {
	if s.appLogger == nil {
		return
	}
	level, reason := models.LogLevelError, "call_share_failed"
	switch {
	case errors.Is(err, pkg.ErrForbidden):
		level, reason = models.LogLevelWarn, "not_call_owner"
	case errors.Is(err, pkg.ErrConflict):
		level, reason = models.LogLevelWarn, "call_media_not_ready"
	}
	s.appLogger.Log(level, models.LogCategoryScreenShare, &userID, nil, "screen share token refused: "+reason,
		map[string]string{"reason": reason, "call_id": callID, "error": err.Error()})
}

func (s *P2PCallService) RecordCallShareStop(userID, callID, engine, reason, detail string, aliveMs int64) {
	if s.appLogger != nil {
		logShareStop(s.appLogger, userID, "call_id", callID, engine, reason, detail, aliveMs)
	}
}

func (s *P2PCallService) RecordCallShareFallback(userID, callID, engine, reason, detail string) {
	if s.appLogger != nil {
		logShareFallback(s.appLogger, userID, "call_id", callID, engine, reason, detail)
	}
}
