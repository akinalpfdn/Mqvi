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
		s.dmCalls[id] = callID
		s.cancelDeferredJoinLocked(id)
		delete(s.forceMoveGrants, id)
		for channel := range s.pendingJoins {
			s.clearPendingJoinLocked(channel, id)
		}
		if st := s.states[id]; st != nil {
			if st.OwnerApp != "" {
				s.emitToAppLocked(st.ServerID, id, st.OwnerApp, ws.Event{Op: ws.OpVoiceReplaced, Data: ws.VoiceReplacedData{ChannelID: st.ChannelID}})
			}
			released := s.removeVoiceStateLocked(st, models.VoiceEndLeft)
			go s.removeParticipantFromLiveKit(st.ServerID, st.ChannelID, id, released)
		}
	}
}

func (s *voiceService) EndDMCall(callID, caller, receiver string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, id := range []string{caller, receiver} {
		if s.dmCalls[id] == callID {
			delete(s.dmCalls, id)
		}
	}
}
