// Package services — voice joins whose authorization could not be read yet.
package services

import (
	"errors"
	"fmt"
	"log"
	"strconv"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"
)

// ErrVoiceJoinDeferred is a websocket join that could not be decided because a read failed. It is
// not a refusal: the join is tried again in the background (deferJoin).
var ErrVoiceJoinDeferred = errors.New("voice join deferred: authorization could not be read")

// defaultJoinRetryDelays space the background tries of a deferred join: about 30 s in all. The
// typical cause is a restart, when every client re-asserts at once and the database is busiest.
var defaultJoinRetryDelays = []time.Duration{2 * time.Second, 4 * time.Second, 8 * time.Second, 16 * time.Second}

// joinAttempt owns a websocket join from the first read through its retries.
// Its generation fences late reads. The locked copy holds the latest media flags.
type joinAttempt struct {
	reply       func(ws.Event)
	gen         uint64
	userID      string
	username    string
	displayName string
	avatarURL   string
	channelID   string
	isMuted     bool
	isDeafened  bool
	// app is the sending connection's running app (empty: a client that names none). intent is
	// ws.VoiceIntentJoin, ws.VoiceIntentReassert, or empty for a client before ownership, which never
	// takes a call over in place: an old app waking up must not end the call another device is in.
	app         string
	intent      string
	joinID      string
	activityKey string
}

// joinDecision is joinAuthorized's answer. joinUnknown means a read failed: nothing was decided.
type joinDecision int

const (
	joinAllowed joinDecision = iota
	joinMoved
	joinRefused
	joinUnknown
)

// A channel read may still be outstanding: the empty queue key is for direct
// replies without a server. Never turn a socket-only reply into a user broadcast.
func (s *voiceService) replyToJoinLocked(serverID string, req joinAttempt, op string) {
	event := ws.Event{Op: op, Data: ws.VoiceDisconnectData{JoinID: req.joinID}}
	if op == ws.OpVoiceReplaced {
		event.Data = ws.VoiceReplacedData{ChannelID: req.channelID, JoinID: req.joinID}
	}
	s.sendJoinEventLocked(serverID, req, event)
}

func (s *voiceService) sendJoinEventLocked(serverID string, req joinAttempt, event ws.Event) {
	if req.app != "" {
		s.egress.toApp(serverID, req.userID, req.app, event)
	} else if req.reply != nil {
		s.egress.submit(serverID, func() { req.reply(event) })
	} else if s.states[req.userID] == nil {
		// In-process callers without a socket or app retain the legacy fallback.
		s.emitToAppLocked(serverID, req.userID, "", event)
	}
}

// interruptJoinLocked retires an uncommitted request. The established owner
// is only replaced when a new join actually lands, or by BeginDMCall itself.
func (s *voiceService) interruptJoinLocked(userID, nextApp, nextJoin, op string) {
	d, ok := s.joinAttempts[userID]
	if !ok {
		return
	}
	s.cancelJoinAttemptLocked(userID)
	st := s.states[userID]
	if st != nil && d.app != "" && st.OwnerApp == d.app && st.JoinID == d.joinID {
		// The owner's read started first. Apply it before yielding the slot:
		// a takeover can still fail, leaving this call in place.
		if op == ws.OpVoiceReplaced && d.app != nextApp {
			s.refreshLiveJoinLocked(st, d)
		}
		return
	}
	fate, known := s.calls.fate(userID, d.joinID, time.Now())
	if d.joinID != nextJoin && (st == nil || st.JoinID != d.joinID) && (!known || fate.kind == models.VoiceEndReaped) {
		kind := fateReplaced
		if op == ws.OpVoiceForceDisconnect {
			kind = models.VoiceEndLeft
		}
		s.calls.recordFate(userID, d.joinID, kind, time.Now())
	}
	if op == ws.OpVoiceForceDisconnect || d.app != nextApp {
		s.replyToJoinLocked("", d, op)
	}
}

// A refresh of the established call needs no new grant. It can finish on
// either side of a competing read without consuming the other app's token.
func (s *voiceService) refreshLiveJoinLocked(st *models.VoiceState, req joinAttempt) bool {
	if st == nil || st.OwnerApp != req.app || st.JoinID != req.joinID {
		return false
	}
	if req.joinID == "" && (req.intent != ws.VoiceIntentReassert || st.ChannelID != req.channelID) {
		return false
	}
	if st.ChannelID != req.channelID {
		return s.answerKnownJoinLocked(st, true, req, st.ServerID)
	}
	s.refreshOwnerLocked(st, req)
	return true
}

// A returning owner may refresh its live call during another app's read,
// including when its acknowledgement was lost. It cannot cancel that read.
func (s *voiceService) beginJoinLocked(req joinAttempt, now time.Time) uint64 {
	if d, waiting := s.joinAttempts[req.userID]; waiting {
		st := s.states[req.userID]
		same := d.joinID == req.joinID && d.app == req.app
		if !same && s.refreshLiveJoinLocked(st, req) {
			return 0
		}
		_, known := s.calls.fate(req.userID, req.joinID, now)
		if !same && (known || req.intent == ws.VoiceIntentReassert) {
			// An older app may not filter signals by join ID. Protect both
			// the active owner and the app already waiting for its new call.
			if d.app != req.app && (st == nil || st.OwnerApp != req.app) {
				if st != nil || !s.answerKnownJoinLocked(nil, false, req, "") {
					s.replyToJoinLocked("", req, ws.OpVoiceReplaced)
				}
			}
			return 0
		}
		s.interruptJoinLocked(req.userID, req.app, req.joinID, ws.OpVoiceReplaced)
	}
	s.joinGeneration++
	req.gen = s.joinGeneration
	s.joinAttempts[req.userID] = req
	return req.gen
}

// runJoin releases only its own slot. A superseded refusal must never
// disconnect a later call, even when that call is itself waiting on a read.
func (s *voiceService) runJoin(req joinAttempt, attempt int) error {
	serverID, err := s.join(req, attempt)
	if errors.Is(err, ErrVoiceJoinDeferred) {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.joinAttempts[req.userID].gen != req.gen {
		return nil
	}
	s.cancelJoinAttemptLocked(req.userID)
	st := s.states[req.userID]
	if attempt > 0 && errors.Is(err, ErrVoiceJoinRefused) && (st == nil || (req.app != "" && req.app != st.OwnerApp)) {
		// A direct refusal is answered by the hub on the requesting socket.
		s.replyToJoinLocked(serverID, req, ws.OpVoiceForceDisconnect)
	}
	return err
}

// deferJoin keeps the room bound during a temporary read failure. The final failure is a refusal; a join
// whose call was taken over, moved or ended since is answered at once. MUST NOT be called under s.mu.
func (s *voiceService) deferJoin(req joinAttempt, attempt int, cause error) error {
	s.mu.Lock()
	if s.joinAttempts[req.userID].gen != req.gen {
		s.mu.Unlock()
		return nil
	}
	if s.settleJoinLocked(req, "") {
		s.mu.Unlock()
		return nil
	}
	if attempt < len(s.joinRetryDelays) {
		if !s.markPendingJoinLocked(req.channelID, req.userID, false, nil) {
			s.mu.Unlock()
			return ErrVoiceJoinRefused
		}
		s.mu.Unlock()

		log.Printf("[voice] join deferred user=%s channel=%s try=%d: %v", req.userID, req.channelID, attempt+1, cause)
		time.AfterFunc(s.joinRetryDelays[attempt], func() { s.retryDeferredJoin(req, attempt+1) })
		return ErrVoiceJoinDeferred
	}
	s.mu.Unlock()

	log.Printf("[voice] join dropped user=%s channel=%s after %d tries: %v", req.userID, req.channelID, attempt+1, cause)
	s.logError(models.LogCategoryVoice, &req.userID, "voice join dropped: authorization could not be read", map[string]string{
		"channel_id": req.channelID, "tries": strconv.Itoa(attempt + 1), "error": cause.Error(),
	})
	return fmt.Errorf("%w (%v)", ErrVoiceJoinRefused, cause)
}

func (s *voiceService) retryDeferredJoin(req joinAttempt, attempt int) {
	online := s.userOnline(req.userID)
	s.mu.Lock()
	if s.joinAttempts[req.userID].gen != req.gen {
		s.mu.Unlock()
		return
	}
	if !online {
		s.cancelJoinAttemptLocked(req.userID)
		s.mu.Unlock()
		return
	}
	s.mu.Unlock()
	// runJoin sends any final refusal to the requesting app.
	_ = s.runJoin(req, attempt)
}

// A token issued while this request was waiting has its own marker.
func (s *voiceService) cancelJoinAttemptLocked(userID string) {
	if d, ok := s.joinAttempts[userID]; ok {
		delete(s.joinAttempts, userID)
		if pending, ok := s.pendingJoins[d.channelID][userID]; ok && pending.token == nil && !pending.viaMove {
			s.clearPendingJoinLocked(d.channelID, userID)
		}
	}
}

// cancelJoinAttemptOfLocked is cancelJoinAttemptLocked for a leave from app of the call joinID (any,
// if empty): another app's leave, or a late leave of an earlier call, does not cancel a join this app
// is waiting on. MUST be called under s.mu.
func (s *voiceService) cancelJoinAttemptOfLocked(userID, app, joinID string) {
	if d, ok := s.joinAttempts[userID]; ok && sameApp(d.app, app) && (joinID == "" || d.joinID == joinID) {
		s.cancelJoinAttemptLocked(userID)
	}
}

// userOnline reports whether userID has a websocket. Without an online source, assume they do.
func (s *voiceService) userOnline(userID string) bool {
	if s.onlineChecker == nil {
		return true
	}
	for _, id := range s.onlineChecker.GetOnlineUserIDs() {
		if id == userID {
			return true
		}
	}
	return false
}
