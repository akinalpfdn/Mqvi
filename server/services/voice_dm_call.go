package services

import (
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"
)

// Lock order: call registry, then voice. Channel joins consult this reservation
// under the voice lock and never call back into the call registry.
type DMCallVoice interface {
	BeginDMCall(callID, caller, receiver string)
	EndDMCall(callID, caller, receiver string)
}

func (s *voiceService) BeginDMCall(callID, caller, receiver string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.dmCalls == nil {
		s.dmCalls = make(map[string]string)
	}
	for _, id := range []string{caller, receiver} {
		if id == "" {
			continue
		} // A group participant transitions individually.
		s.dmCalls[id] = callID
		s.interruptJoinLocked(id, "", "", ws.OpVoiceForceDisconnect)
		delete(s.forceMoveGrants, id)
		for channel, users := range s.pendingJoins {
			// The token may already be connected while the WS read is in flight.
			// Only target rooms we issued a token for, never an arbitrary WS channel.
			st := s.states[id]
			if token := users[id].token; token != nil && token.serverID != "" && (st == nil || st.ChannelID != channel) {
				s.startDMDepartureLocked(token.serverID, channel, id, s.channelInstances[channel])
			}
			s.clearPendingJoinLocked(channel, id)
		}
		if st := s.states[id]; st != nil {
			if st.OwnerApp != "" {
				s.emitToAppLocked(st.ServerID, id, st.OwnerApp, ws.Event{Op: ws.OpVoiceReplaced, Data: ws.VoiceReplacedData{ChannelID: st.ChannelID, JoinID: st.JoinID}})
			}
			released := s.removeVoiceStateLocked(st, models.VoiceEndLeft)
			s.startDMDepartureLocked(st.ServerID, st.ChannelID, id, released)
		}
	}
}

type dmDeparture struct{ userID, channelID string }

// A sweep may see the old participant between releasing the voice state and
// completing the bounded LiveKit removal. Wait outside mu before judging it.
func (s *voiceService) startDMDepartureLocked(serverID, channelID, userID, instanceID string) {
	if s.dmDepartures == nil {
		s.dmDepartures = make(map[dmDeparture]chan struct{})
	}
	key := dmDeparture{userID, channelID}
	done := make(chan struct{})
	s.dmDepartures[key] = done
	go func() {
		s.removeParticipantForDM(serverID, channelID, userID, instanceID)
		s.mu.Lock()
		if s.dmDepartures[key] == done {
			delete(s.dmDepartures, key)
		}
		close(done)
		s.mu.Unlock()
	}()
}

func (s *voiceService) removeParticipantForDM(serverID, channelID, userID, instanceID string) {
	s.removeRoomParticipant(serverID, channelID, userID, instanceID, func() bool {
		return s.speakStillAsked(userID, channelID)
	})
}

func (s *voiceService) EndDMCall(callID, caller, receiver string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, id := range []string{caller, receiver} {
		if id == "" {
			continue
		} // A group participant transitions individually.
		if s.dmCalls[id] == callID {
			delete(s.dmCalls, id)
		}
	}
}
