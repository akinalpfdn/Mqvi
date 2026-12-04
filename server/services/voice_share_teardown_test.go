package services

import (
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/akinalp/mqvi/models"

	livekit "github.com/livekit/protocol/livekit"
	"google.golang.org/protobuf/proto"
)

// removalSFU records the identities a RemoveParticipant names and answers not_found for anyone not
// in the room, as LiveKit does.
type removalSFU struct {
	srv     *httptest.Server
	mu      sync.Mutex
	present map[string]bool
	removed []string
}

func newRemovalSFU(t *testing.T, present ...string) *removalSFU {
	t.Helper()
	r := &removalSFU{present: map[string]bool{}}
	for _, id := range present {
		r.present[id] = true
	}
	r.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if !strings.HasSuffix(req.URL.Path, "/RemoveParticipant") {
			t.Errorf("unexpected LiveKit call %s", req.URL.Path)
			return
		}
		raw, err := io.ReadAll(req.Body)
		if err != nil {
			t.Errorf("read body: %v", err)
			return
		}
		var in livekit.RoomParticipantIdentity
		if err := proto.Unmarshal(raw, &in); err != nil {
			t.Errorf("decode: %v", err)
			return
		}
		r.mu.Lock()
		r.removed = append(r.removed, in.Identity)
		here := r.present[in.Identity]
		r.mu.Unlock()
		if !here {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"code":"not_found","msg":"participant not found"}`))
			return
		}
		w.Header().Set("Content-Type", "application/protobuf")
		body, _ := proto.Marshal(&livekit.RemoveParticipantResponse{})
		_, _ = w.Write(body)
	}))
	t.Cleanup(r.srv.Close)
	return r
}

func (r *removalSFU) removedIDs() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.removed)
}

type recordingVoiceLog struct {
	mu       sync.Mutex
	messages []string
}

func (l *recordingVoiceLog) Log(_ models.LogLevel, _ models.LogCategory, _, _ *string, message string, _ map[string]string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.messages = append(l.messages, message)
}

// A screen share from the desktop helper is a second participant, "{userID}_ss". Removing only the
// user left a kicked user's share streaming into the channel.
func TestRemoveParticipantFromLiveKit_AlsoRemovesTheUsersScreenShare(t *testing.T) {
	sfu := newRemovalSFU(t, "u1", "u1_ss")
	s, _ := sweepHarness(t, sfu.srv.URL)
	bindChannel(s, "ch1")

	s.removeParticipantFromLiveKit("srv1", "ch1", "u1", "lk1")

	got := sfu.removedIDs()
	if !slices.Contains(got, "u1") || !slices.Contains(got, "u1_ss") {
		t.Fatalf("removed %v, want both u1 and u1_ss", got)
	}
}

// Most users leave without sharing, so the share's absence is the normal case: it must not write a
// warning to the admin log on every leave.
func TestRemoveParticipantFromLiveKit_ANoShareIsNotLogged(t *testing.T) {
	sfu := newRemovalSFU(t, "u1")
	s, _ := sweepHarness(t, sfu.srv.URL)
	bindChannel(s, "ch1")
	logs := &recordingVoiceLog{}
	s.SetAppLogger(logs)

	s.removeParticipantFromLiveKit("srv1", "ch1", "u1", "lk1")

	if got := sfu.removedIDs(); !slices.Contains(got, "u1_ss") {
		t.Fatalf("removed %v, want the share asked for too", got)
	}
	logs.mu.Lock()
	defer logs.mu.Unlock()
	if len(logs.messages) != 0 {
		t.Fatalf("admin log got %v for a user who was not sharing", logs.messages)
	}
}
