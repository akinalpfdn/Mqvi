package services

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/google/uuid"
)

type ringRegistrations interface {
	ListByUser(context.Context, string) ([]models.PushToken, error)
}
type ringSessions interface {
	GetByID(context.Context, string) (*models.Session, error)
}

// The signing key has exactly the lifetime of the in-memory calls. The capability
// travels to one installation, never in a websocket broadcast or a request URL.
type RingActions struct {
	secret   [32]byte
	tokens   ringRegistrations
	sessions ringSessions
}

func NewRingActions(tokens ringRegistrations, sessions ringSessions) *RingActions {
	a := &RingActions{tokens: tokens, sessions: sessions}
	rand.Read(a.secret[:])
	return a
}

func (a *RingActions) key(id string, t models.PushToken) string {
	supported := (t.Platform == "android" && t.TokenType == models.PushTokenTypeFCM) ||
		(t.Platform == "ios" && t.TokenType == models.PushTokenTypeAPNsVoIP)
	if a == nil || !supported || t.ID == "" ||
		t.DeviceID == nil || *t.DeviceID == "" || t.SessionID == nil || *t.SessionID == "" {
		return ""
	}
	mac := hmac.New(sha256.New, a.secret[:])
	// Length boundaries matter even for installation ids supplied by clients.
	_ = json.NewEncoder(mac).Encode([]string{id, t.ID, t.UserID, *t.DeviceID, *t.SessionID, t.Token})
	return hex.EncodeToString(mac.Sum(nil))
}

func (a *RingActions) registration(ctx context.Context, user, id, key string) (*models.PushToken, error) {
	if a == nil || len(key) != 64 {
		return nil, pkg.ErrForbidden
	}
	tokens, err := a.tokens.ListByUser(ctx, user)
	if err != nil {
		return nil, err
	}
	for _, t := range tokens {
		if t.UserID != user || !hmac.Equal([]byte(a.key(id, t)), []byte(key)) {
			continue
		}
		return &t, nil
	}
	return nil, pkg.ErrForbidden
}

type ringAuthorization struct {
	user, sid string
	revoked   bool // protected by the call registry lock
}

type NotificationAnswer struct {
	*models.CallMediaToken
	RejoinKey   string `json:"rejoin_key,omitempty"`
	GroupCallID string `json:"group_call_id,omitempty"`
	InstanceID  string `json:"instance_id"`
	EndKey      string `json:"end_key"`
	KeepAliveMs string `json:"keep_alive_ms"`
}

func (s *P2PCallService) RespondToRing(ctx context.Context, id, key string, accept bool) (*NotificationAnswer, error) {
	s.mu.RLock()
	call := s.activeCalls[id]
	var ring *GroupRing
	if s.groups != nil {
		ring = s.groups.rings[id]
	}
	if (ring == nil && (call == nil || call.Status != models.P2PCallStatusRinging)) || s.rooms == nil || s.graceWindow <= 0 {
		s.mu.RUnlock()
		return nil, pkg.ErrForbidden
	}
	var user string
	if ring != nil {
		user = ring.User
	} else {
		user = call.ReceiverID
	}
	s.mu.RUnlock()
	t, err := s.actions.registration(ctx, user, id, key)
	if err != nil {
		return nil, err
	}
	// Register before reading the session. Earlier revocations are visible in
	// the database. Later ones invalidate only this login under the commit lock.
	proof := &ringAuthorization{user: user, sid: *t.SessionID}
	s.mu.Lock()
	if s.ringChecks == nil {
		s.ringChecks = make(map[*ringAuthorization]struct{})
	}
	s.ringChecks[proof] = struct{}{}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.ringChecks, proof)
		s.mu.Unlock()
	}()
	session, err := s.actions.sessions.GetByID(ctx, proof.sid)
	if err != nil || session == nil || session.UserID != user || !session.ExpiresAt.After(time.Now()) {
		return nil, pkg.ErrForbidden
	}
	receiver, err := s.userGetter.GetByID(ctx, user)
	if err != nil || receiver == nil || receiver.IsPlatformBanned {
		return nil, pkg.ErrForbidden
	}
	if ring != nil {
		if !t.GroupCalls {
			return nil, pkg.ErrForbidden
		}
		return s.groups.respond(ctx, ring, proof, *t.DeviceID, accept)
	}
	if !accept {
		return nil, s.declineCall(user, "", *t.DeviceID, id, proof)
	}
	app := uuid.NewString()
	// A native answer has no socket. Start its bounded grace timer atomically
	// with acceptance. Native /alive extends it until the page adopts the call.
	if err := s.acceptCall(user, "notification:"+app, app, *t.DeviceID, id, proof); err != nil {
		return nil, err
	}
	s.mu.RLock()
	endKey := call.ReceiverEndKey
	s.mu.RUnlock()
	grant, err := s.TokenForCall(ctx, user, id, app, *t.SessionID)
	if err != nil || ctx.Err() != nil {
		_ = s.EndCallWithKey(id, endKey)
		if err == nil {
			err = ctx.Err()
		}
		return nil, err
	}
	return &NotificationAnswer{CallMediaToken: grant, InstanceID: app, EndKey: endKey, KeepAliveMs: s.keepAliveInterval()}, nil
}
