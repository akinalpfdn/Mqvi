package services

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/ws"
)

func TestNativeSpeechBelongsOnlyToTheCurrentJoin(t *testing.T) {
	h := newAudienceHarness(t)
	s := h.svc
	key := strings.Repeat("a", 64)
	join := ws.VoiceJoin{UserID: "member", ChannelID: openCh, JoinID: "one", App: appPhone, ActivityKey: key, Intent: ws.VoiceIntentJoin}
	if err := s.JoinVoice(join); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-2 * time.Hour)
	s.mu.Lock()
	s.states["member"].LastActivity = old
	s.mu.Unlock()
	s.NativeSpeech("member", strings.Repeat("b", 64), true)
	if !s.GetUserVoiceState("member").LastActivity.Equal(old) {
		t.Fatal("wrong activity key accepted")
	}
	s.mu.Lock()
	s.states["member"].IsMuted = true
	s.mu.Unlock()
	s.NativeSpeech("member", key, false)
	if !s.GetUserVoiceState("member").LastActivity.Equal(old) {
		t.Fatal("muted phone advanced activity")
	}
	s.mu.Lock()
	s.states["member"].IsMuted = false
	s.mu.Unlock()
	s.NativeSpeech("member", key, false)
	st := s.GetUserVoiceState("member")
	if !st.LastActivity.After(old) || st.LastNativeSpeech.IsZero() {
		t.Fatal("native speech lost without a socket")
	}
	data, err := json.Marshal(st)
	if err != nil || strings.Contains(string(data), key) {
		t.Fatal("activity key exposed")
	}
	h.joinAs("member", openCh, appPC, ws.VoiceIntentJoin, "two")
	before := s.GetUserVoiceState("member").LastActivity
	s.NativeSpeech("member", key, true)
	if !s.GetUserVoiceState("member").LastActivity.Equal(before) {
		t.Fatal("previous phone advanced the new call")
	}
}

func TestNativeSpeechExtendsOfflineCeilingOnlyWhilePresent(t *testing.T) {
	for _, present := range []bool{true, false} {
		var users []string
		if present {
			users = []string{"u1"}
		}
		s, _ := sfuHarness(t, newCountingSFU(t, users...))
		putInVoice(s, "u1", "ch1")
		s.mu.Lock()
		s.offlineSince["u1"] = time.Now().Add(-wsAbsentCeiling - time.Minute)
		s.states["u1"].LastNativeSpeech = time.Now()
		s.mu.Unlock()
		s.sweepOrphanStates()
		if stillInVoice(s, "u1") != present {
			t.Fatalf("speech must preserve SFU checks, present=%v", present)
		}
	}
}

func TestNativeSpeechAfterCallKitUnmuteWithSleepingPage(t *testing.T) {
	s := newAudienceHarness(t).svc
	key := strings.Repeat("a", 64)
	if err := s.JoinVoice(ws.VoiceJoin{UserID: "member", ChannelID: openCh, JoinID: "one", App: appPhone, ActivityKey: key, Intent: ws.VoiceIntentJoin}); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	for _, moderated := range []bool{true, false} {
		s.mu.Lock()
		st := s.states["member"]
		st.IsMuted, st.IsServerMuted, st.LastActivity = true, moderated, old
		s.mu.Unlock()
		s.NativeSpeech("member", key, true)
		got := s.GetUserVoiceState("member")
		if got.LastActivity.After(old) == moderated || got.LastNativeSpeech.IsZero() != moderated {
			t.Errorf("unexpected activity for server mute %v", moderated)
		}
		if !got.IsMuted || got.IsServerMuted != moderated {
			t.Fatal("a speech report changed the mute switches")
		}
	}
}
