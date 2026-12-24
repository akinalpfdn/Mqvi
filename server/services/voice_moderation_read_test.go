package services

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/livekit/protocol/auth"
	livekit "github.com/livekit/protocol/livekit"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/ws"
)

// Every place that starts a voice session or grants its microphone reads the member's stored server
// mute / deafen: leaving and rejoining, a switch, a reconnect or a restart must not shed them. Deafen
// is used where a mute would also call the SFU, which the audience harness does not model.

// fakeModerationReader is the stored row per serverID:userID. afterGet, when set, runs once a read
// has taken its value: a moderator's write landing right after the caller read the row.
type fakeModerationReader struct {
	mu       sync.Mutex
	rows     map[string]models.VoiceModeration
	err      error
	reads    int
	afterGet func(reads int)
}

func newFakeModerationReader() *fakeModerationReader {
	return &fakeModerationReader{rows: map[string]models.VoiceModeration{}}
}

func (f *fakeModerationReader) Get(_ context.Context, serverID, userID string) (models.VoiceModeration, error) {
	f.mu.Lock()
	f.reads++
	hook, reads, err, row := f.afterGet, f.reads, f.err, f.rows[serverID+":"+userID]
	f.mu.Unlock()
	if hook != nil {
		hook(reads)
	}
	if err != nil {
		return models.VoiceModeration{}, err
	}
	return row, nil
}

func (f *fakeModerationReader) set(serverID, userID string, m models.VoiceModeration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.rows[serverID+":"+userID] = m
}

func moderatedHarness(t *testing.T) (*audienceHarness, *fakeModerationReader) {
	t.Helper()
	h := newAudienceHarness(t)
	store := newFakeModerationReader()
	h.svc.SetVoiceModerationReader(store)
	return h, store
}

func TestJoin_ShouldCarryTheStoredFlags(t *testing.T) {
	deafened := models.VoiceModeration{ServerDeafened: true}
	tests := []struct {
		name    string
		stored  map[string]models.VoiceModeration // serverID:userID
		prepare func(h *audienceHarness)          // what the user did before the join under test
		joinTo  string
		want    models.VoiceModeration
	}{
		{"a first join", map[string]models.VoiceModeration{audServer + ":insider": deafened}, nil, openCh, deafened},
		{"a rejoin after leaving", map[string]models.VoiceModeration{audServer + ":insider": deafened},
			func(h *audienceHarness) {
				h.join("insider", openCh)
				h.svc.LeaveVoice(ws.VoiceLeave{UserID: "insider"})
			}, openCh, deafened},
		{"a switch within the server", map[string]models.VoiceModeration{audServer + ":insider": deafened},
			func(h *audienceHarness) { h.join("insider", openCh) }, hiddenCh, deafened},
		{"a join in another server", map[string]models.VoiceModeration{audServer + ":insider": deafened}, nil, otherCh, models.VoiceModeration{}},
		{"a join after the flag was lifted", map[string]models.VoiceModeration{}, nil, openCh, models.VoiceModeration{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// Arrange
			h, store := moderatedHarness(t)
			for key, m := range tt.stored {
				store.rows[key] = m
			}
			if tt.prepare != nil {
				tt.prepare(h)
			}

			// Act
			h.join("insider", tt.joinTo)

			// Assert
			st := h.svc.GetUserVoiceState("insider")
			if st == nil || st.IsServerMuted != tt.want.ServerMuted || st.IsServerDeafened != tt.want.ServerDeafened {
				t.Fatalf("session %+v, want %+v", st, tt.want)
			}
		})
	}
}

// The others in the channel learn the flags with the join itself, not from a later update.
func TestJoin_ShouldAnnounceTheStoredFlagsWithTheJoin(t *testing.T) {
	h, store := moderatedHarness(t)
	store.set(audServer, "insider", models.VoiceModeration{ServerDeafened: true})
	h.join("member", openCh)
	h.log.reset()

	h.join("insider", openCh)

	for _, e := range h.log.to("member") {
		if d, ok := e.Data.(ws.VoiceStateUpdateBroadcast); ok && d.Action == "join" && d.UserID == "insider" {
			if !d.IsServerDeafened {
				t.Fatalf("join announced without the stored deafen: %+v", d)
			}
			return
		}
	}
	t.Fatal("member was not told of the join")
}

// A row that cannot be read is not "neither": the join waits rather than letting a muted member in.
func TestJoin_ShouldNotStartASessionWhenTheFlagsCannotBeRead(t *testing.T) {
	h, store := moderatedHarness(t)
	store.err = errors.New("database is locked")

	_ = joinWithoutApp(h.svc, "insider", "insider", "insider", "", openCh, false, false)

	if st := h.svc.GetUserVoiceState("insider"); st != nil {
		t.Fatalf("a session started on unread flags: %+v", st)
	}
}

// A moderator's write between the join's read and its insert found no session to follow. The join
// reads again once the session exists, off the websocket's read loop (the sync waits for the SFU).
func TestJoin_ShouldFollowAWriteThatLandedMidJoin(t *testing.T) {
	h, store := moderatedHarness(t)
	store.afterGet = func(reads int) {
		if reads == 1 { // right after the join's first read, before its insert
			store.set(audServer, "insider", models.VoiceModeration{ServerDeafened: true})
		}
	}

	h.join("insider", openCh)

	waitFor(t, "the session to follow the write", func() bool {
		st := h.svc.GetUserVoiceState("insider")
		return st != nil && st.IsServerDeafened
	})
}

// Writes and syncs racing: each sync reads, then applies, under one lock, so the session ends as the
// last row whatever order the goroutines finish in.
func TestSyncVoiceModeration_ShouldLeaveTheSessionAsTheLastRow(t *testing.T) {
	h, store := moderatedHarness(t)
	h.join("insider", openCh)

	var writeMu sync.Mutex // a write and its sync are one moderator action; actions overlap freely
	var wg sync.WaitGroup
	for i := 0; i < 200; i++ {
		wg.Add(1)
		go func(on bool) {
			defer wg.Done()
			writeMu.Lock()
			store.set(audServer, "insider", models.VoiceModeration{ServerDeafened: on})
			writeMu.Unlock()
			if err := h.svc.SyncVoiceModeration(context.Background(), audServer, "insider"); err != nil {
				t.Errorf("sync: %v", err)
			}
		}(i%2 == 0)
	}
	wg.Wait()

	last := store.rows[audServer+":insider"]
	if st := h.svc.GetUserVoiceState("insider"); st == nil || st.IsServerDeafened != last.ServerDeafened {
		t.Fatalf("session %+v diverged from the last row %+v", st, last)
	}
}

// ── Tokens and permission rebuilds ──────────────────────────────────────────────────────────────

func tokenSources(t *testing.T, token string) (canPublish bool, sources []string) {
	t.Helper()
	v, err := auth.ParseAPIToken(token)
	if err != nil {
		t.Fatalf("parse token: %v", err)
	}
	_, claims, err := v.Verify("devsecret")
	if err != nil {
		t.Fatalf("verify token: %v", err)
	}
	return claims.Video.GetCanPublish(), claims.Video.CanPublishSources
}

func TestToken_ShouldFollowTheStoredMute(t *testing.T) {
	tests := []struct {
		name    string
		stored  models.VoiceModeration
		wantMic bool
	}{
		{"should leave the microphone out for a server-muted member", models.VoiceModeration{ServerMuted: true}, false},
		{"should keep the microphone for a member who is not", models.VoiceModeration{}, true},
		{"should keep the microphone for a member who is only deafened", models.VoiceModeration{ServerDeafened: true}, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, _ := intruderHarness(t, speakingMember())
			store := newFakeModerationReader()
			store.set("srv1", "member", tt.stored)
			s.SetVoiceModerationReader(store)

			resp, err := s.GenerateToken(context.Background(), "member", "m", "", "ch1")
			if err != nil {
				t.Fatalf("token: %v", err)
			}

			canPublish, sources := tokenSources(t, resp.Token)
			mic := canPublish && (len(sources) == 0 || containsString(sources, "microphone"))
			if mic != tt.wantMic {
				t.Fatalf("microphone granted %v (publish %v, sources %v), want %v", mic, canPublish, sources, tt.wantMic)
			}
		})
	}
}

func TestToken_ShouldBeRefusedWhenTheFlagsCannotBeRead(t *testing.T) {
	s, _ := intruderHarness(t, speakingMember())
	store := newFakeModerationReader()
	store.err = errors.New("database is locked")
	s.SetVoiceModerationReader(store)

	if _, err := s.GenerateToken(context.Background(), "member", "m", "", "ch1"); err == nil {
		t.Fatal("a token was issued on unread flags")
	}
}

// A participant on a token who is not in voice (mid-join, or an old token the data sweep rewrites)
// gets the permission the stored flags give, not a microphone.
func TestChannelPermission_ShouldFollowTheStoredMuteForSomeoneNotInVoice(t *testing.T) {
	s, _ := intruderHarness(t, &testutil.MockChannelPermResolver{
		ResolveChannelPermissionsFn: func(context.Context, string, string) (models.Permission, error) {
			return models.PermViewChannel | models.PermConnectVoice | models.PermSpeak, nil
		},
	})
	store := newFakeModerationReader()
	store.set("srv1", "outsider", models.VoiceModeration{ServerMuted: true})
	s.SetVoiceModerationReader(store)

	basis, ok := s.participantBasis(context.Background(), "srv1", "ch1", "outsider")
	if !ok {
		t.Fatal("basis not read")
	}
	desire, ok := s.desiredParticipant("ch1", "outsider", basis)
	if !ok {
		t.Fatal("permission not built")
	}
	perm := desire.permission
	if !perm.CanPublish || containsSource(perm.CanPublishSources, livekit.TrackSource_MICROPHONE) || len(perm.CanPublishSources) == 0 {
		t.Fatalf("permission %+v grants the microphone to a server-muted member", perm)
	}
}

func containsString(list []string, want string) bool {
	for _, s := range list {
		if s == want {
			return true
		}
	}
	return false
}
