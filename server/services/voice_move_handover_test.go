package services

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/crypto"
	"github.com/akinalp/mqvi/testutil"

	livekit "github.com/livekit/protocol/livekit"
	"google.golang.org/protobuf/proto"
)

// A moved user's native engine is told where to go over the old room, because a phone may have put
// the page — the only thing that followed a move before — to sleep (measured 2026-12-11: the engine was
// removed from the old room and joined the new one only when the app came back to the foreground).

// handoverSFU records SendData and RemoveParticipant calls; it can refuse SendData.
type handoverSFU struct {
	srv       *httptest.Server
	mu        sync.Mutex
	sent      []*livekit.SendDataRequest
	removed   []string
	removedIn []string // the room of each removal, by index
	updates   []*livekit.UpdateParticipantRequest
	refuseAll bool
	refuseUpd bool
	goneUpd   bool            // the moved user is not in the old room any more
	goneOnce  map[string]bool // rooms whose first permission update finds nobody (an engine still on its way)
	goneRooms map[string]bool // rooms the engine never reaches: every permission update finds nobody
}

func newHandoverSFU(t *testing.T) *handoverSFU {
	t.Helper()
	f := &handoverSFU{}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		raw, err := io.ReadAll(req.Body)
		if err != nil {
			t.Errorf("read body: %v", err)
			return
		}
		f.mu.Lock()
		defer f.mu.Unlock()
		switch {
		case strings.HasSuffix(req.URL.Path, "/SendData"):
			if f.refuseAll {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusInternalServerError)
				_, _ = w.Write([]byte(`{"code":"internal","msg":"refused"}`))
				return
			}
			in := &livekit.SendDataRequest{}
			if err := proto.Unmarshal(raw, in); err != nil {
				t.Errorf("decode SendData: %v", err)
				return
			}
			f.sent = append(f.sent, in)
			w.Header().Set("Content-Type", "application/protobuf")
			body, _ := proto.Marshal(&livekit.SendDataResponse{})
			_, _ = w.Write(body)
		case strings.HasSuffix(req.URL.Path, "/UpdateParticipant"):
			if f.goneOnce != nil || f.goneRooms != nil {
				probe := &livekit.UpdateParticipantRequest{}
				if err := proto.Unmarshal(raw, probe); err == nil && (f.goneOnce[probe.GetRoom()] || f.goneRooms[probe.GetRoom()]) {
					delete(f.goneOnce, probe.GetRoom())
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusNotFound)
					_, _ = w.Write([]byte(`{"code":"not_found","msg":"participant not found"}`))
					return
				}
			}
			if f.goneUpd {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusNotFound)
				_, _ = w.Write([]byte(`{"code":"not_found","msg":"participant not found"}`))
				return
			}
			if f.refuseUpd {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusInternalServerError)
				_, _ = w.Write([]byte(`{"code":"internal","msg":"refused"}`))
				return
			}
			in := &livekit.UpdateParticipantRequest{}
			if err := proto.Unmarshal(raw, in); err != nil {
				t.Errorf("decode UpdateParticipant: %v", err)
				return
			}
			f.updates = append(f.updates, in)
			w.Header().Set("Content-Type", "application/protobuf")
			body, _ := proto.Marshal(&livekit.ParticipantInfo{})
			_, _ = w.Write(body)
		case strings.HasSuffix(req.URL.Path, "/RemoveParticipant"):
			in := &livekit.RoomParticipantIdentity{}
			if err := proto.Unmarshal(raw, in); err != nil {
				t.Errorf("decode RemoveParticipant: %v", err)
				return
			}
			f.removed = append(f.removed, in.Identity)
			f.removedIn = append(f.removedIn, in.Room)
			w.Header().Set("Content-Type", "application/protobuf")
			body, _ := proto.Marshal(&livekit.RemoveParticipantResponse{})
			_, _ = w.Write(body)
		default:
			// Other calls (room listings by background sweeps) are not under test.
			w.Header().Set("Content-Type", "application/protobuf")
			body, _ := proto.Marshal(&livekit.ListParticipantsResponse{})
			_, _ = w.Write(body)
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *handoverSFU) snapshot() ([]*livekit.SendDataRequest, []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]*livekit.SendDataRequest(nil), f.sent...), append([]string(nil), f.removed...)
}

// moveSvc is a voice service whose LiveKit is sfu, with a user "mover" (an admin) and "moved" in
// channel "ch-a", and "ch-b" and "ch-c" to move to, all on one server.
func moveSvc(t *testing.T, sfu *handoverSFU) *voiceService {
	t.Helper()
	key := make([]byte, 32)
	apiKey, err := crypto.Encrypt("devkey", key)
	if err != nil {
		t.Fatalf("encrypt api key: %v", err)
	}
	apiSecret, err := crypto.Encrypt("devsecret", key)
	if err != nil {
		t.Fatalf("encrypt api secret: %v", err)
	}
	channels := &testutil.MockChannelRepo{
		GetByIDFn: func(_ context.Context, id string) (*models.Channel, error) {
			return &models.Channel{ID: id, Name: "name-" + id, ServerID: "srv1", Type: models.ChannelTypeVoice}, nil
		},
	}
	perms := &testutil.MockChannelPermResolver{
		ResolveChannelPermissionsFn: func(context.Context, string, string) (models.Permission, error) {
			return models.PermAll, nil
		},
	}
	svc := inlineEgress(NewVoiceService(channels, &urlPinnedGetter{url: sfu.srv.URL, apiKey: apiKey, apiSecret: apiSecret},
		nil, perms, &testutil.MockBroadcaster{}, openAudience{}, openAudience{}, nil, nil, key,
		&testutil.MockFileURLSigner{}, nil, nil))
	svc.moveHandoverGrace = 30 * time.Millisecond
	for _, ch := range []string{"ch-a", "ch-b", "ch-c"} {
		bindChannel(svc, ch)
	}
	for _, u := range []string{"mover", "moved"} {
		if err := joinWithoutApp(svc, u, u, u, "", "ch-a", false, false); err != nil {
			t.Fatalf("join %s: %v", u, err)
		}
	}
	return svc
}

// decodeHandover opens the envelope as an engine does: the MAC under the recipient's move key first
// (moveSvc's secret is all zeros), then the move.
func decodeHandover(t *testing.T, req *livekit.SendDataRequest) moveHandoverMessage {
	t.Helper()
	var envelope moveHandoverEnvelope
	if err := json.Unmarshal(req.Data, &envelope); err != nil {
		t.Fatalf("decode hand-over envelope: %v", err)
	}
	if envelope.V != moveHandoverVersion {
		t.Fatalf("envelope version %d", envelope.V)
	}
	key, err := moveKeyFor(make([]byte, 32), req.GetDestinationIdentities()[0])
	if err != nil {
		t.Fatalf("move key: %v", err)
	}
	if envelope.MAC != signMove(key, []byte(envelope.Move)) {
		t.Fatalf("the hand-over's MAC does not verify under the recipient's key")
	}
	var msg moveHandoverMessage
	if err := json.Unmarshal([]byte(envelope.Move), &msg); err != nil {
		t.Fatalf("decode hand-over: %v", err)
	}
	return msg
}

func TestMoveHandover_SendsTheTargetRoomToTheMovedUserOnly(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })

	sent, _ := sfu.snapshot()
	req := sent[0]
	if got := req.GetDestinationIdentities(); len(got) != 1 || got[0] != "moved" {
		t.Fatalf("destination = %v, want only the moved user", got)
	}
	if req.GetTopic() != MoveHandoverTopic || req.GetKind() != livekit.DataPacket_RELIABLE {
		t.Fatalf("topic %q kind %v", req.GetTopic(), req.GetKind())
	}
	if req.GetRoom() != fixedRoomName("srv1", "ch-a") {
		t.Fatalf("sent in room %q, want the old room", req.GetRoom())
	}
	msg := decodeHandover(t, req)
	if msg.ChannelID != "ch-b" || msg.ServerID != "srv1" || msg.ChannelName != "name-ch-b" || msg.URL != sfu.srv.URL || msg.Token == "" || msg.Seq == 0 {
		t.Fatalf("hand-over = %+v", msg)
	}
}

// A client that does not follow (an old app) stays in the old room through the grace: the hand-over is
// sent once more, and after that grace the user is removed.
func TestMoveHandover_RemovesTheUserFromTheOldRoomAfterTheGrace(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 100 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	if _, removed := sfu.snapshot(); len(removed) != 1 || removed[0] != "moved_ss" {
		t.Fatalf("removed %v before the grace, want only the desktop share", removed)
	}

	waitFor(t, "the removal", func() bool { _, removed := sfu.snapshot(); return countIdentity(removed, "moved") == 1 })
	sent, _ := sfu.snapshot()
	if len(sent) != 2 {
		t.Fatalf("sent %d hand-overs before removing, want the first and one more", len(sent))
	}
}

// An engine still joining the old room ignored the hand-over (it does, mid-join) and was removed from it at
// the end of the grace, out of voice with the page asleep. It is sent again, the same move, first.
func TestMoveHandover_SendsTheMoveAgainBeforeRemovingAUserStillInTheOldRoom(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 100 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the second hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 2 })

	sent, removed := sfu.snapshot()
	if countIdentity(removed, "moved") != 0 {
		t.Fatalf("removed %v before the move was sent again", removed)
	}
	first, again := decodeHandover(t, sent[0]), decodeHandover(t, sent[1])
	if sent[1].GetRoom() != fixedRoomName("srv1", "ch-a") || again.ChannelID != "ch-b" || again.Seq != first.Seq {
		t.Fatalf("sent %+v in %q, want the same move over the old room", again, sent[1].GetRoom())
	}
}

// Followed the first time (gone from the old room): nothing is sent again and nothing removed.
func TestMoveHandover_SendsNothingAgainToAUserWhoFollowed(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 50 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	sfu.mu.Lock()
	sfu.goneUpd = true // the engine left the old room
	sfu.mu.Unlock()
	time.Sleep(6 * svc.moveHandoverGrace)

	if sent, removed := sfu.snapshot(); len(sent) != 1 || countIdentity(removed, "moved") != 0 {
		t.Fatalf("sent %d hand-overs and removed %v from a user who followed", len(sent), removed)
	}
}

func TestMoveHandover_FallsBackToRemovingAtOnceWhenItCannotBeSent(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.refuseAll = true
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = time.Hour // the fallback must not wait for it

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}

	waitFor(t, "the moved user's removal", func() bool {
		_, removed := sfu.snapshot()
		for _, identity := range removed {
			if identity == "moved" {
				return true
			}
		}
		return false
	})
}

func TestMoveHandover_NumbersMovesSoTheLastOneWins(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("first move: %v", err)
	}
	waitFor(t, "the first hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-c"); err != nil {
		t.Fatalf("second move: %v", err)
	}
	waitFor(t, "the second hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 2 })

	sent, _ := sfu.snapshot()
	first, second := decodeHandover(t, sent[0]), decodeHandover(t, sent[1])
	if second.Seq <= first.Seq || second.ChannelID != "ch-c" {
		t.Fatalf("first %+v, second %+v", first, second)
	}
}

func TestMoveHandover_LeavesTheForceMoveGrantForThePage(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })

	svc.mu.Lock()
	grant, ok := svc.forceMoveGrants["moved"]
	svc.mu.Unlock()
	if !ok || grant.channelID != "ch-b" {
		t.Fatalf("grant = %+v (present %v): the page's own path lost its one-time pass", grant, ok)
	}
}

func TestMoveHandover_NumbersAboveTheStartTimeSoARestartDoesNotReuseThem(t *testing.T) {
	before := uint64(time.Now().UnixMilli())
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })

	sent, _ := sfu.snapshot()
	if seq := decodeHandover(t, sent[0]).Seq; seq <= before || seq >= 1<<53 {
		t.Fatalf("seq %d: want above %d (the start time) and exact in JavaScript", seq, before)
	}
}

// The hand-over is trusted because nobody but the server can send data in a channel room: no token or
// permission update may give a member that right back.
func TestMoveHandover_NoMemberMaySendDataInAChannelRoom(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)

	joined, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", "ch-b")
	if err != nil {
		t.Fatalf("join token: %v", err)
	}
	if tokenClaims(t, joined.Token).Video.GetCanPublishData() {
		t.Error("a channel token lets its holder send data: a member could fake a move hand-over")
	}

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-c"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	sent, _ := sfu.snapshot()
	if tokenClaims(t, decodeHandover(t, sent[0]).Token).Video.GetCanPublishData() {
		t.Error("the hand-over's own token lets the moved user send data")
	}

	for _, muted := range []bool{true, false} {
		for _, canSpeak := range []bool{true, false} {
			if buildServerMutePermission(muted, canSpeak).CanPublishData {
				t.Errorf("server mute update (muted %v, speak %v) gives data back", muted, canSpeak)
			}
		}
	}
}

// removalsIn lists who was removed from the room.
func (f *handoverSFU) removalsIn(room string) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for i, identity := range f.removed {
		if f.removedIn[i] == room {
			out = append(out, identity)
		}
	}
	return out
}

// A user moved A→B and back to A within the grace was removed from A when the first move's grace
// ended: a drop, a reconnect, and a share started meanwhile lost.
func TestMoveHandover_LeavesAUserMovedBackInTheOldRoom(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 150 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-a"); err != nil {
		t.Fatalf("move back: %v", err)
	}
	// The move back's own removal, from B, comes after the first move's grace has ended.
	waitFor(t, "the removal from B", func() bool {
		for _, identity := range sfu.removalsIn(fixedRoomName("srv1", "ch-b")) {
			if identity == "moved" {
				return true
			}
		}
		return false
	})

	// Their desktop share went at the first move; nothing is removed from A once they are back.
	if got := sfu.removalsIn(fixedRoomName("srv1", "ch-a")); len(got) != 1 || got[0] != "moved_ss" {
		t.Fatalf("removed %v from A, where the user is again", got)
	}
}

func TestMoveHandover_LeavesAUserWhoJoinedTheOldChannelAgain(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 100 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	if err := joinWithoutApp(svc, "moved", "moved", "moved", "", "ch-a", false, false); err != nil {
		t.Fatalf("join A again: %v", err)
	}
	time.Sleep(3 * svc.moveHandoverGrace)

	// Their desktop share went at the move; nothing is removed from A once they joined it again.
	if got := sfu.removalsIn(fixedRoomName("srv1", "ch-a")); len(got) != 1 || got[0] != "moved_ss" {
		t.Fatalf("removed %v from A, which the user joined again", got)
	}
}

// The source room's binding is released when its last member leaves during the grace; the removal
// must still reach the instance the moved user was on, or a client that ignored the move stays in it.
func TestMoveHandover_RemovesFromTheOldRoomEvenIfItWasReleasedMeanwhile(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 150 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	if err := leaveWithoutApp(svc, "mover"); err != nil {
		t.Fatalf("mover leaves A: %v", err)
	}
	svc.mu.RLock()
	_, stillBound := svc.channelInstances["ch-a"]
	svc.mu.RUnlock()
	if stillBound {
		t.Fatal("fixture: A should be released once its last member left")
	}

	waitFor(t, "the moved user's removal from A", func() bool {
		for _, identity := range sfu.removalsIn(fixedRoomName("srv1", "ch-a")) {
			if identity == "moved" {
				return true
			}
		}
		return false
	})
}

// A move used to remove the user from the old room at once. With the hand-over they stay for the
// grace, so their publishing is taken away first: a client that does not follow (an old app asleep)
// is no longer heard in the room it was moved out of.
func TestMoveHandover_StopsTheMovedUserBeingHeardInTheOldRoomAtOnce(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = time.Hour

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })

	sfu.mu.Lock()
	updates := append([]*livekit.UpdateParticipantRequest(nil), sfu.updates...)
	sfu.mu.Unlock()
	if len(updates) != 1 {
		t.Fatalf("updates = %v, want one", updates)
	}
	u := updates[0]
	if u.GetIdentity() != "moved" || u.GetRoom() != fixedRoomName("srv1", "ch-a") {
		t.Fatalf("updated %s in %s", u.GetIdentity(), u.GetRoom())
	}
	if p := u.GetPermission(); p.GetCanPublish() || p.GetCanPublishData() || !p.GetCanSubscribe() {
		t.Fatalf("permission %+v: want publishing off, listening on", p)
	}
	if got := sfu.removalsIn(fixedRoomName("srv1", "ch-a")); len(got) != 1 || got[0] != "moved_ss" {
		t.Fatalf("removed %v at the move, want the desktop share", got)
	}
}

func TestMoveHandover_RemovesAtOnceWhenPublishingCannotBeStopped(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.refuseUpd = true
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = time.Hour // the fallback must not wait for it

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}

	waitFor(t, "the removal", func() bool { _, removed := sfu.snapshot(); return len(removed) >= 1 })
	if sent, removed := sfu.snapshot(); removed[0] != "moved" || len(sent) != 0 {
		t.Fatalf("removed %v, sent %d hand-overs: want the user removed at once and nothing sent", removed, len(sent))
	}
}

// A server mute belongs to the call in its channel: a join elsewhere starts unmuted. A switch takes
// the target's token while still in the old channel, and the old mute baked into it left the user
// silent in the new channel while every client showed them unmuted.
func TestVoiceToken_KeepsAServerMuteToItsOwnChannel(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.mu.Lock()
	svc.states["moved"].IsServerMuted = true
	svc.mu.Unlock()

	elsewhere, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", "ch-b")
	if err != nil {
		t.Fatalf("token for B: %v", err)
	}
	if sources := tokenClaims(t, elsewhere.Token).Video.CanPublishSources; len(sources) != 0 {
		t.Errorf("token for another channel carries the mute: sources %v", sources)
	}

	same, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", "ch-a")
	if err != nil {
		t.Fatalf("token for A: %v", err)
	}
	for _, source := range tokenClaims(t, same.Token).Video.CanPublishSources {
		if source == "microphone" {
			t.Fatal("the muted channel's token lets the microphone publish")
		}
	}
	if len(tokenClaims(t, same.Token).Video.CanPublishSources) == 0 {
		t.Fatal("the muted channel's token carries no mute")
	}
}

// Taken out of voice while the engine was on its way, the user was removed from a target room they had
// not reached yet; the engine then joined it with the hand-over's token, unseen and still publishing.
// Kicked after the hand-over went: the engine joining the target with its token is removed from it within
// a step of the grace, not at its end (it heard the room until then).
func TestMoveHandover_RemovesAUserTakenOutOfVoiceDuringTheGraceFromTheTarget(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 2 * time.Second

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	kickedAt := time.Now()
	if err := svc.AdminDisconnectUser(context.Background(), "mover", "moved"); err != nil {
		t.Fatalf("disconnect: %v", err)
	}

	// The disconnect's own removal, then the settling's.
	waitFor(t, "the removal from B", func() bool {
		return countIdentity(sfu.removalsIn(fixedRoomName("srv1", "ch-b")), "moved") >= 2
	})
	if waited := time.Since(kickedAt); waited >= svc.moveHandoverGrace/2 {
		t.Fatalf("removed from the target %s after the kick; want within a step of the grace", waited)
	}
}

// Kicked before the hand-over went: nothing is sent (its token would let the engine into the target),
// and the user is taken out of the old room at once.
func TestMoveHandover_SendsNothingToAUserKickedBeforeItWent(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	target, _ := svc.channelGetter.GetByID(context.Background(), "ch-b")
	svc.mu.Lock()
	delete(svc.states, "moved")
	svc.mu.Unlock()

	svc.handOverMove(moveHandover{seq: 1, userID: "moved", sourceServerID: "srv1", sourceChannelID: "ch-a", target: target})

	waitFor(t, "the removal from A", func() bool {
		return countIdentity(sfu.removalsIn(fixedRoomName("srv1", "ch-a")), "moved") == 1
	})
	if sent, _ := sfu.snapshot(); len(sent) != 0 {
		t.Fatalf("sent %d hand-overs to a user out of voice", len(sent))
	}
}

// Stopping the server ends the hand-overs waiting out their grace: no removal after it.
func TestMoveHandover_StopsWithTheService(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 300 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	svc.Stop()
	time.Sleep(3 * svc.moveHandoverGrace)

	if sent, removed := sfu.snapshot(); len(sent) != 1 || countIdentity(removed, "moved") != 0 {
		t.Fatalf("after Stop: %d hand-overs sent, removed %v", len(sent), removed)
	}
}

func TestMoveHandover_LeavesTheTargetRoomAloneForAUserInVoice(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 50 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	time.Sleep(4 * svc.moveHandoverGrace)

	if got := sfu.removalsIn(fixedRoomName("srv1", "ch-b")); len(got) != 0 {
		t.Fatalf("removed %v from B, where the moved user is", got)
	}
}

// Taken out and joining the target again themselves: their own connection is left alone.
func TestMoveHandover_LeavesAUserRejoiningTheTargetAlone(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 100 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	time.Sleep(10 * time.Millisecond) // their own token comes after the hand-over's
	if _, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", "ch-b"); err != nil {
		t.Fatalf("token: %v", err)
	}
	if err := svc.AdminDisconnectUser(context.Background(), "mover", "moved"); err != nil {
		t.Fatalf("disconnect: %v", err)
	}
	time.Sleep(4 * svc.moveHandoverGrace)

	// The admin disconnect's own removal is the only one.
	if got := countIdentity(sfu.removalsIn(fixedRoomName("srv1", "ch-b")), "moved"); got != 1 {
		t.Fatalf("removed the user from B %d times, want only the disconnect's", got)
	}
}

// The page's join after a move is a same-channel re-assert; it left the move token's marker in place
// for a minute, during which a kicked user was still taken as mid-join.
func TestJoinVoice_SameChannelReassertClearsThePendingMarker(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)

	if _, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", "ch-a"); err != nil {
		t.Fatalf("token: %v", err)
	}
	if err := joinWithoutApp(svc, "moved", "moved", "moved", "", "ch-a", false, false); err != nil {
		t.Fatalf("re-assert: %v", err)
	}

	svc.mu.RLock()
	_, pending := svc.pendingJoins["ch-a"]["moved"]
	svc.mu.RUnlock()
	if pending {
		t.Fatal("the token marker outlived the join that used it")
	}
}

func countIdentity(ids []string, identity string) int {
	n := 0
	for _, id := range ids {
		if id == identity {
			n++
		}
	}
	return n
}

// A desktop swaps rooms on the force-move event, often before the hand-over is under way: it is out of
// the old room already. That is no failure: no warning, no removal, and no token minted for nothing.
func TestMoveHandover_DoesNothingForAUserAlreadyOutOfTheOldRoom(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.goneUpd = true
	logs := &recordingAppLogger{}
	svc := moveSvc(t, sfu)
	svc.appLogger = logs
	svc.moveHandoverGrace = 30 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the share's removal", func() bool { _, removed := sfu.snapshot(); return len(removed) == 1 })
	time.Sleep(4 * svc.moveHandoverGrace)

	sent, removed := sfu.snapshot()
	if len(sent) != 0 || countIdentity(removed, "moved") != 0 {
		t.Fatalf("sent %d hand-overs, removed %v; want none sent and only a share left behind removed", len(sent), removed)
	}
	if got := logs.warnings(); len(got) != 0 {
		t.Fatalf("logged %v for a move that went as it should", got)
	}
	svc.mu.RLock()
	_, minted := svc.pendingJoins["ch-b"]["moved"]
	svc.mu.RUnlock()
	if minted {
		t.Fatal("a target token was minted for a user who had already moved")
	}
}

// recordingAppLogger keeps the admin log's warnings and errors; the hand-over writes from its goroutine.
type recordingAppLogger struct {
	mu      sync.Mutex
	entries []string
}

func (l *recordingAppLogger) Log(level models.LogLevel, _ models.LogCategory, _, _ *string, message string, _ map[string]string) {
	if level != models.LogLevelWarn && level != models.LogLevelError {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.entries = append(l.entries, message)
}

func (l *recordingAppLogger) warnings() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.entries...)
}

// A→B, then B→C while the engine was still on its way to B: the second hand-over found nobody in B and
// was lost, and the engine stayed in B unseen with the page asleep. The first move's settling sends it again.
func TestMoveHandover_ForwardsAMoveLostWhileTheEngineWasOnItsWay(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.goneOnce = map[string]bool{fixedRoomName("srv1", "ch-b"): true}
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 100 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move to B: %v", err)
	}
	waitFor(t, "the first hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	svc.mu.RLock()
	bPassphrase := svc.roomPassphrases[fixedRoomName("srv1", "ch-b")] // gone once the move to C empties B
	svc.mu.RUnlock()
	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-c"); err != nil {
		t.Fatalf("move to C: %v", err)
	}

	// Both the second move's own retry and the first move's settling send it; the engine follows the
	// first that arrives and drops the other by its number.
	waitFor(t, "the second move sent again over B", func() bool { sent, _ := sfu.snapshot(); return len(sent) >= 2 })
	sent, _ := sfu.snapshot()
	first := decodeHandover(t, sent[0])
	for _, req := range sent[1:] {
		again := decodeHandover(t, req)
		if req.GetRoom() != fixedRoomName("srv1", "ch-b") || again.ChannelID != "ch-c" || again.Seq <= first.Seq {
			t.Fatalf("sent %+v in %q, want only the move to C over B, numbered after the first", again, req.GetRoom())
		}
		// Sealed with B's passphrase as the engine in B holds it, though B has lost its own by now.
		if got, err := openMovePassphrase(t, bPassphrase, again.E2EESealed, "ch-c"); err != nil || got == "" {
			t.Fatalf("the move to C does not open with B's passphrase: %q, %v", got, err)
		}
	}
}

// Joined another channel themselves during the grace: an engine that reached the target anyway is not
// the call any more.
func TestMoveHandover_RemovesFromTheTargetAUserWhoJoinedElsewhere(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 100 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	if err := joinWithoutApp(svc, "moved", "moved", "moved", "", "ch-c", false, false); err != nil {
		t.Fatalf("join C: %v", err)
	}
	// The join's own leave of B removes from B at once, before the engine is there; the settling
	// removes it again once the grace is over.
	waitFor(t, "the removal from B after the grace", func() bool {
		return countIdentity(sfu.removalsIn(fixedRoomName("srv1", "ch-b")), "moved") >= 2
	})
	if sent, _ := sfu.snapshot(); len(sent) != 1 {
		t.Fatalf("sent %d hand-overs, want only the move's own", len(sent))
	}
}

// A→B while the engine was still joining A (it ignores a hand-over then), and back to A within the
// grace: the hand-over had taken the right to speak in A and nothing gave it back.
func TestMoveHandover_GivesTheSpeakingRightBackToAUserMovedBack(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.goneOnce = map[string]bool{fixedRoomName("srv1", "ch-b"): true}
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 100 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move to B: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-a"); err != nil {
		t.Fatalf("move back: %v", err)
	}

	want := buildServerMutePermission(false, true)
	waitFor(t, "the speaking right back in A", func() bool {
		sfu.mu.Lock()
		defer sfu.mu.Unlock()
		for _, u := range sfu.updates {
			if u.GetRoom() == fixedRoomName("srv1", "ch-a") && u.GetIdentity() == "moved" && proto.Equal(u.GetPermission(), want) {
				return true
			}
		}
		return false
	})
}

// Moved in the middle of a full reconnect: not in the old room for the hand-over, back in it a moment
// later on its old token, unseen there and still able to speak. Asked again after the grace, it is there.
func TestMoveHandover_SendsTheMoveToAnEngineBackFromAReconnect(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.goneOnce = map[string]bool{fixedRoomName("srv1", "ch-a"): true}
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 100 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}

	waitFor(t, "the hand-over after the reconnect", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	sent, _ := sfu.snapshot()
	if msg := decodeHandover(t, sent[0]); sent[0].GetRoom() != fixedRoomName("srv1", "ch-a") || msg.ChannelID != "ch-b" {
		t.Fatalf("sent %+v in %q, want the move to B over A", msg, sent[0].GetRoom())
	}
}

// X→Y, then Y→Z before the first hand-over went: its token lets the engine into Y on the way to Z. Minted
// as before it let the engine speak there, unlisted, and without the server mute (baked only for the
// call's own channel).
func TestMoveHandover_MintsAListenOnlyTokenForATargetTheCallHasMovedOnFrom(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	target, _ := svc.channelGetter.GetByID(context.Background(), "ch-b")
	svc.mu.Lock()
	svc.states["moved"].ChannelID = "ch-c"
	svc.states["moved"].MoveSeq = 2
	svc.mu.Unlock()

	if _, err := svc.sendMoveHandover(moveHandover{seq: 1, userID: "moved", sourceServerID: "srv1", sourceChannelID: "ch-a", target: target}); err != nil {
		t.Fatalf("hand-over: %v", err)
	}

	sent, _ := sfu.snapshot()
	claims := tokenClaims(t, decodeHandover(t, sent[0]).Token)
	if claims.Video == nil || claims.Video.GetCanPublish() {
		t.Fatalf("token for the passed-through target may publish: %+v", claims.Video)
	}
}

// A→B, then B→C while the engine was still on its way to B: it publishes in B with the first move's token
// until the second hand-over reaches it. That is sent, and B silenced, within a step of the engine
// arriving, not after a whole grace.
func TestMoveHandover_ReachesAnEngineArrivingInTheOldRoomWithinAStep(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.goneOnce = map[string]bool{fixedRoomName("srv1", "ch-b"): true}
	svc := moveSvc(t, sfu)
	svc.moveHandoverGrace = 2 * time.Second

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move to B: %v", err)
	}
	waitFor(t, "the first hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	movedAgain := time.Now()
	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-c"); err != nil {
		t.Fatalf("move to C: %v", err)
	}

	waitFor(t, "the move to C over B", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 2 })
	if waited := time.Since(movedAgain); waited >= svc.moveHandoverGrace/2 {
		t.Fatalf("the move to C reached B %s after it was made; want within a step of the grace", waited)
	}
	sfu.mu.Lock()
	defer sfu.mu.Unlock()
	for _, u := range sfu.updates {
		if u.GetRoom() == fixedRoomName("srv1", "ch-b") && u.GetIdentity() == "moved" {
			if !proto.Equal(u.GetPermission(), &livekit.ParticipantPermission{CanSubscribe: true}) {
				t.Fatalf("B got %v for the user, want only listening", u.GetPermission())
			}
			return
		}
	}
	t.Fatal("the user was never silenced in B")
}

// A→B→C→D before the engine reached B: B→C's hand-over waits in B and gave up when C→D came; C→D's waits in
// C, where the engine never goes. The engine stayed in B, unlisted and heard. The move waiting in B carries
// the latest one along and hands D over the moment the engine is there.
func TestMoveHandover_HandsTheLatestOfThreeMovesToTheEngineWhereItWent(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.goneOnce = map[string]bool{fixedRoomName("srv1", "ch-b"): true}
	sfu.goneRooms = map[string]bool{fixedRoomName("srv1", "ch-c"): true}
	svc := moveSvc(t, sfu)
	bindChannel(svc, "ch-d")
	svc.moveHandoverGrace = 800 * time.Millisecond

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move to B: %v", err)
	}
	waitFor(t, "the first hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	for _, ch := range []string{"ch-c", "ch-d"} {
		if err := svc.MoveUser(context.Background(), "mover", "moved", ch); err != nil {
			t.Fatalf("move to %s: %v", ch, err)
		}
	}

	waitFor(t, "the move to D over B", func() bool {
		sent, _ := sfu.snapshot()
		for _, req := range sent[1:] {
			if req.GetRoom() == fixedRoomName("srv1", "ch-b") && decodeHandover(t, req).ChannelID == "ch-d" {
				return true
			}
		}
		return false
	})
}

// Moved, then joined another channel themselves before the hand-over went: that join owns the call. The
// hand-over would have silenced their new session's old room and sent the engine to the move's target.
func TestMoveHandover_SendsNothingToAUserWhoJoinedElsewhereBeforeItWent(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	target, _ := svc.channelGetter.GetByID(context.Background(), "ch-b")
	svc.mu.Lock()
	svc.states["moved"].MoveSeq = 0 // a call of their own join, after a move numbered 1
	svc.mu.Unlock()

	svc.handOverMove(moveHandover{seq: 1, userID: "moved", sourceServerID: "srv1", sourceChannelID: "ch-a", target: target})

	sent, removed := sfu.snapshot()
	sfu.mu.Lock()
	updates := len(sfu.updates)
	sfu.mu.Unlock()
	// Only the desktop share the move ended leaves the old room; the user's new session there is untouched.
	if len(sent) != 0 || updates != 0 || len(removed) != 1 || removed[0] != "moved_ss" {
		t.Fatalf("sent %d, removed %v, updated %d for a call joined anew", len(sent), removed, updates)
	}
}
