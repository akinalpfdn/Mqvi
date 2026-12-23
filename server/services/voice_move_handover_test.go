package services

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/crypto"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/ws"

	livekit "github.com/livekit/protocol/livekit"
	"google.golang.org/protobuf/proto"
)

// A moved user's native engine is handed the move over LiveKit data, because a phone may have put the
// page — the only thing that followed a move before — to sleep (measured 2026-12-11). The courier
// (voice_move_courier.go) does it; these tests walk its table against a LiveKit that knows where the
// engine is.

// handoverSFU is a LiveKit whose rooms hold participants, and whose "moved" engine can follow a hand-over
// it receives: it leaves the room it is in and joins the target after delay, or ignores the next few.
type handoverSFU struct {
	srv *httptest.Server
	mu  sync.Mutex

	present map[string]map[string]bool // room -> identities in it
	sent    []*livekit.SendDataRequest
	removed []roomIdentity
	updates []*livekit.UpdateParticipantRequest
	// Events the voice service sent to users' apps, under their own lock: the test egress delivers them
	// inside the service's lock, and the fake's own lock is taken before the service's elsewhere.
	eventsMu sync.Mutex
	events   []userEvent

	follow       bool          // the engine follows a hand-over...
	delay        time.Duration // ...arriving in the target this long after it left the room it was in
	delayFn      func() time.Duration
	ignore       int         // hand-overs it ignores first (it was still joining)
	ignoreFn     func() bool // or, per hand-over, whether it ignores it
	refuseSend   bool
	refuseUpdate bool

	engineSeq uint64                      // the latest move the engine followed (it drops older and equal ones)
	arriving  int                         // connections on their way into a room
	engineGen int                         // bumped by every join the engine starts: a later one replaces an earlier
	silenced  map[roomIdentity]bool       // whose speaking right was taken, where
	onRemove  func(room, identity string) // runs as a removal arrives
	// Runs as a removal arrives too, but outside the fake's lock: it may hold the removal back.
	holdRemoval func()

	// What a participant holds as LiveKit lists it: attributes and permission, set by a test (a token)
	// and changed by UpdateParticipant as LiveKit does. Absent: none listed.
	held map[roomIdentity]*livekit.ParticipantInfo
}

type roomIdentity struct{ room, identity string }

type userEvent struct {
	userID string
	event  ws.Event
}

func newHandoverSFU(t *testing.T) *handoverSFU {
	t.Helper()
	f := &handoverSFU{
		present: map[string]map[string]bool{fixedRoomName("srv1", "ch-a"): {"mover": true, "moved": true}},
		follow:  true,
		delay:   20 * time.Millisecond,
	}
	f.srv = httptest.NewServer(http.HandlerFunc(f.serve(t)))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *handoverSFU) serve(t *testing.T) func(http.ResponseWriter, *http.Request) {
	notFound := func(w http.ResponseWriter) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"code":"not_found","msg":"participant not found"}`))
	}
	refused := func(w http.ResponseWriter) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"code":"internal","msg":"refused"}`))
	}
	reply := func(w http.ResponseWriter, msg proto.Message) {
		w.Header().Set("Content-Type", "application/protobuf")
		body, _ := proto.Marshal(msg)
		_, _ = w.Write(body)
	}
	return func(w http.ResponseWriter, req *http.Request) {
		raw, err := io.ReadAll(req.Body)
		if err != nil {
			t.Errorf("read body: %v", err)
			return
		}
		if strings.HasSuffix(req.URL.Path, "/RemoveParticipant") {
			f.mu.Lock()
			hold := f.holdRemoval
			f.mu.Unlock()
			if hold != nil {
				hold()
			}
		}
		f.mu.Lock()
		defer f.mu.Unlock()
		switch {
		case strings.HasSuffix(req.URL.Path, "/GetParticipant"):
			in := &livekit.RoomParticipantIdentity{}
			_ = proto.Unmarshal(raw, in)
			if !f.present[in.Room][in.Identity] {
				notFound(w)
				return
			}
			reply(w, f.infoLocked(in.Room, in.Identity))
		case strings.HasSuffix(req.URL.Path, "/UpdateParticipant"):
			in := &livekit.UpdateParticipantRequest{}
			_ = proto.Unmarshal(raw, in)
			if f.refuseUpdate {
				refused(w)
				return
			}
			if !f.present[in.Room][in.Identity] {
				notFound(w)
				return
			}
			f.updates = append(f.updates, in)
			if f.silenced == nil {
				f.silenced = map[roomIdentity]bool{}
			}
			if in.Permission != nil { // as LiveKit: an update without a permission (attributes only) leaves it
				f.silenced[roomIdentity{in.Room, in.Identity}] = !in.GetPermission().GetCanPublish()
			}
			f.applyHeldLocked(in)
			reply(w, &livekit.ParticipantInfo{Identity: in.Identity})
		case strings.HasSuffix(req.URL.Path, "/RemoveParticipant"):
			in := &livekit.RoomParticipantIdentity{}
			_ = proto.Unmarshal(raw, in)
			if f.onRemove != nil {
				f.onRemove(in.Room, in.Identity)
			}
			f.removed = append(f.removed, roomIdentity{in.Room, in.Identity})
			if !f.present[in.Room][in.Identity] {
				notFound(w)
				return
			}
			delete(f.present[in.Room], in.Identity)
			reply(w, &livekit.RemoveParticipantResponse{})
		case strings.HasSuffix(req.URL.Path, "/SendData"):
			if f.refuseSend {
				refused(w)
				return
			}
			in := &livekit.SendDataRequest{}
			_ = proto.Unmarshal(raw, in)
			f.sent = append(f.sent, in)
			f.deliverLocked(in)
			reply(w, &livekit.SendDataResponse{})
		default:
			resp := &livekit.ListParticipantsResponse{}
			in := &livekit.ListParticipantsRequest{}
			_ = proto.Unmarshal(raw, in)
			for identity := range f.present[in.Room] {
				resp.Participants = append(resp.Participants, f.infoLocked(in.Room, identity))
			}
			reply(w, resp)
		}
	}
}

// infoLocked is a participant as LiveKit reports it: what a test had it hold, or else what an unmuted
// member's channel token gives, less a speaking right taken since.
func (f *handoverSFU) infoLocked(room, identity string) *livekit.ParticipantInfo {
	info := &livekit.ParticipantInfo{Identity: identity, Sid: "PA_" + room + "_" + identity, Permission: channelPublishPermission(false, models.PermAll)}
	if h := f.held[roomIdentity{room, identity}]; h != nil {
		info.Attributes, info.Permission = h.Attributes, h.Permission
	} else if f.silenced[roomIdentity{room, identity}] {
		info.Permission = &livekit.ParticipantPermission{CanSubscribe: true}
	}
	return info
}

// deliverLocked is the engine receiving a hand-over in the room it is in. As the native engines do, it
// leaves that room at once and joins the target a moment later; a later move's join replaces it.
func (f *handoverSFU) deliverLocked(in *livekit.SendDataRequest) {
	identity := in.GetDestinationIdentities()[0]
	if !f.follow || !f.present[in.Room][identity] {
		return
	}
	if f.ignore > 0 {
		f.ignore--
		return
	}
	if f.ignoreFn != nil && f.ignoreFn() {
		return
	}
	var envelope moveHandoverEnvelope
	var msg moveHandoverMessage
	if json.Unmarshal(in.Data, &envelope) != nil || json.Unmarshal([]byte(envelope.Move), &msg) != nil {
		return
	}
	if msg.Seq <= f.engineSeq {
		return
	}
	f.engineSeq = msg.Seq
	f.engineGen++
	gen, to := f.engineGen, fixedRoomName(msg.ServerID, msg.ChannelID)
	delete(f.present[in.Room], identity)
	delay := f.delay
	if f.delayFn != nil {
		delay = f.delayFn()
	}
	f.arriveLocked(identity, to, delay, gen)
}

// arriveLocked places identity in room after delay, unless a later join replaced this one (gen) by then.
func (f *handoverSFU) arriveLocked(identity, room string, delay time.Duration, gen int) {
	f.arriving++
	time.AfterFunc(delay, func() {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.arriving--
		if f.engineGen == gen {
			f.placeLocked(identity, room)
		}
	})
}

// hold sets what identity's participant in room holds, as a token would.
func (f *handoverSFU) hold(room, identity string, attributes map[string]string, permission *livekit.ParticipantPermission) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.held == nil {
		f.held = map[roomIdentity]*livekit.ParticipantInfo{}
	}
	f.held[roomIdentity{room, identity}] = &livekit.ParticipantInfo{Identity: identity, Attributes: attributes, Permission: permission}
}

// heldBy is a copy of what identity's participant in room holds now: the fake's handler changes the held
// one under its lock while a test reads the copy.
func (f *handoverSFU) heldBy(room, identity string) *livekit.ParticipantInfo {
	f.mu.Lock()
	defer f.mu.Unlock()
	h := f.held[roomIdentity{room, identity}]
	if h == nil {
		return nil
	}
	return proto.Clone(h).(*livekit.ParticipantInfo)
}

// applyHeldLocked changes a held participant as LiveKit does: attributes merge, an empty value deletes,
// and a permission replaces the old one.
func (f *handoverSFU) applyHeldLocked(in *livekit.UpdateParticipantRequest) {
	h := f.held[roomIdentity{in.Room, in.Identity}]
	if h == nil {
		return
	}
	if len(in.Attributes) > 0 && h.Attributes == nil {
		h.Attributes = map[string]string{}
	}
	for k, v := range in.Attributes {
		if v == "" {
			delete(h.Attributes, k)
		} else {
			h.Attributes[k] = v
		}
	}
	if in.Permission != nil {
		h.Permission = in.Permission
	}
}

// placeLocked puts identity in room with a fresh connection: its speaking right is whole again.
func (f *handoverSFU) placeLocked(identity, room string) {
	if f.present[room] == nil {
		f.present[room] = map[string]bool{}
	}
	f.present[room][identity] = true
	delete(f.silenced, roomIdentity{room, identity})
}

// moveEngine takes identity out of from (if still there) and puts it in to; "" is no room. It is the
// page's own connection (a swap, a join, a reconnect): any join the engine had started is replaced.
func (f *handoverSFU) moveEngine(identity, from, to string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.engineGen++
	if from != "" {
		if !f.present[from][identity] {
			return // removed meanwhile: the engine went nowhere
		}
		delete(f.present[from], identity)
	}
	if to != "" {
		f.placeLocked(identity, to)
	}
}

func (f *handoverSFU) isIn(channelID, identity string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.present[fixedRoomName("srv1", channelID)][identity]
}

func (f *handoverSFU) snapshot() ([]*livekit.SendDataRequest, []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var removed []string
	for _, r := range f.removed {
		removed = append(removed, r.identity)
	}
	return append([]*livekit.SendDataRequest(nil), f.sent...), removed
}

// removalsIn lists who was removed from the room.
func (f *handoverSFU) removalsIn(room string) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, r := range f.removed {
		if r.room == room {
			out = append(out, r.identity)
		}
	}
	return out
}

func (f *handoverSFU) updatesIn(room, identity string) []*livekit.ParticipantPermission {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []*livekit.ParticipantPermission
	for _, u := range f.updates {
		if u.GetRoom() == room && u.GetIdentity() == identity {
			out = append(out, u.GetPermission())
		}
	}
	return out
}

func (f *handoverSFU) eventsFor(userID, op string) []ws.Event {
	f.eventsMu.Lock()
	defer f.eventsMu.Unlock()
	var out []ws.Event
	for _, e := range f.events {
		if e.userID == userID && e.event.Op == op {
			out = append(out, e.event)
		}
	}
	return out
}

// moveSvc is a voice service whose LiveKit is sfu, with a user "mover" (an admin) and "moved" in
// channel "ch-a", and "ch-b", "ch-c" and "ch-d" to move to, all on one server.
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
	hub := &testutil.MockBroadcaster{BroadcastToUserFn: func(userID string, event ws.Event) {
		sfu.eventsMu.Lock()
		sfu.events = append(sfu.events, userEvent{userID, event})
		sfu.eventsMu.Unlock()
	}}
	svc := inlineEgress(NewVoiceService(channels, &urlPinnedGetter{url: sfu.srv.URL, apiKey: apiKey, apiSecret: apiSecret},
		nil, perms, hub, openAudience{}, openAudience{}, nil, nil, key,
		&testutil.MockFileURLSigner{}, nil, nil))
	svc.courierTiming = courierTiming{tick: 10 * time.Millisecond, resend: 80 * time.Millisecond, deadline: 600 * time.Millisecond}
	t.Cleanup(svc.Stop)
	for _, ch := range []string{"ch-a", "ch-b", "ch-c", "ch-d"} {
		bindChannel(svc, ch)
	}
	for _, u := range []string{"mover", "moved"} {
		if err := joinWithoutApp(svc, u, u, u, "", "ch-a", false, false); err != nil {
			t.Fatalf("join %s: %v", u, err)
		}
	}
	// The joins' participant writes are setup: done, and out of what a test counts.
	svc.participants.waitIdle(t)
	sfu.mu.Lock()
	sfu.updates = nil
	sfu.mu.Unlock()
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

func courierRunning(svc *voiceService, userID string) bool {
	svc.mu.RLock()
	defer svc.mu.RUnlock()
	_, ok := svc.couriers[userID]
	return ok
}

func move(t *testing.T, svc *voiceService, channelID string) {
	t.Helper()
	if err := svc.MoveUser(context.Background(), "mover", "moved", channelID); err != nil {
		t.Fatalf("move to %s: %v", channelID, err)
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

// ── The courier's table ───────────────────────────────────────────────────────────────────────────

// Engine in the target: done, and out of the room it came from.
func TestCourier_StopsOnceTheEngineIsInTheTarget(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")

	waitFor(t, "the engine in B and the courier done", func() bool { return sfu.isIn("ch-b", "moved") && !courierRunning(svc, "moved") })
	sent, _ := sfu.snapshot()
	if len(sent) != 1 || sent[0].GetRoom() != fixedRoomName("srv1", "ch-a") || decodeHandover(t, sent[0]).ChannelID != "ch-b" {
		t.Fatalf("sent %d hand-overs; want one, to B, over A", len(sent))
	}
}

// A desktop swaps rooms itself on voice_force_move: found in the target, nothing is handed over and no
// token is minted for it.
func TestCourier_HandsNothingToAPageThatSwappedRoomsItself(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	sfu.moveEngine("moved", fixedRoomName("srv1", "ch-a"), fixedRoomName("srv1", "ch-b"))

	move(t, svc, "ch-b")

	waitFor(t, "the courier done", func() bool { return !courierRunning(svc, "moved") })
	if sent, _ := sfu.snapshot(); len(sent) != 0 {
		t.Fatalf("sent %d hand-overs to a page already in the target", len(sent))
	}
	svc.mu.RLock()
	_, minted := svc.pendingJoins["ch-b"]["moved"]
	svc.mu.RUnlock()
	if minted {
		t.Fatal("a target token was minted for a page already there")
	}
}

// Engine in another room: its speaking right there is taken, and the move handed over over it.
func TestCourier_SilencesTheEngineWhereItIsAndHandsTheMoveOverThere(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.follow = false
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")

	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) >= 1 })
	got := sfu.updatesIn(fixedRoomName("srv1", "ch-a"), "moved")
	if len(got) == 0 || !proto.Equal(got[0], &livekit.ParticipantPermission{CanSubscribe: true}) {
		t.Fatalf("A got %v for the user, want only listening", got)
	}
	if got := sfu.removalsIn(fixedRoomName("srv1", "ch-a")); countIdentity(got, "moved_ss") != 1 || countIdentity(got, "moved") != 0 {
		t.Fatalf("removed %v from A: want the desktop share the move ended, and not the user yet", got)
	}
}

// Silenced in A, the engine comes back there on a new connection with its speaking right whole (a
// reconnect, or a move back and away again): silenced again, not taken for the connection it had.
func TestCourier_ShouldSilenceTheEngineAgainOnANewConnection(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.follow = false
	svc := moveSvc(t, sfu)
	roomA := fixedRoomName("srv1", "ch-a")
	silencedInA := func() bool {
		sfu.mu.Lock()
		defer sfu.mu.Unlock()
		return sfu.present[roomA]["moved"] && sfu.silenced[roomIdentity{roomA, "moved"}]
	}
	move(t, svc, "ch-b")
	waitFor(t, "the engine silenced in A", silencedInA)

	sfu.moveEngine("moved", roomA, roomA)

	for deadline := time.Now().Add(svc.courierTiming.deadline / 2); !silencedInA(); time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("still heard in A on the new connection")
		}
	}
}

// The engine ignores a hand-over while it is still joining a room: it goes again, and the engine follows.
func TestCourier_SendsAgainToAnEngineThatIgnoredTheHandOver(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.ignore = 1
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")

	waitFor(t, "the engine in B", func() bool { return sfu.isIn("ch-b", "moved") })
	sent, _ := sfu.snapshot()
	if len(sent) != 2 || decodeHandover(t, sent[0]).Seq != decodeHandover(t, sent[1]).Seq {
		t.Fatalf("sent %d hand-overs; want the same move twice", len(sent))
	}
}

// Engine nowhere (on its way, or reconnecting): the courier waits, and hands the move over as soon as
// the engine is back in a room it may be in.
func TestCourier_WaitsForAnEngineThatIsNowhere(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	sfu.moveEngine("moved", fixedRoomName("srv1", "ch-a"), "") // reconnecting

	move(t, svc, "ch-b")
	time.Sleep(50 * time.Millisecond)
	if sent, _ := sfu.snapshot(); len(sent) != 0 {
		t.Fatalf("sent %d hand-overs to an engine in no room", len(sent))
	}
	sfu.moveEngine("moved", "", fixedRoomName("srv1", "ch-a")) // back on its old token

	waitFor(t, "the engine in B", func() bool { return sfu.isIn("ch-b", "moved") })
}

// Deadline: an engine that never followed is taken out of the old room, and the page is told to move the
// call itself, naming the move.
func TestCourier_GivesUpAtTheDeadlineAndTellsThePage(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.follow = false
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")

	waitFor(t, "the courier done", func() bool { return !courierRunning(svc, "moved") })
	if sfu.isIn("ch-a", "moved") {
		t.Fatal("still in the old room after the deadline")
	}
	fallback := sfu.eventsFor("moved", ws.OpVoiceMoveFallback)
	if len(fallback) != 1 {
		t.Fatalf("got %d fallback events, want one", len(fallback))
	}
	d := fallback[0].Data.(ws.VoiceMoveFallbackData)
	svc.mu.RLock()
	seq := svc.states["moved"].MoveSeq
	svc.mu.RUnlock()
	if d.Seq != seq || d.ChannelID != "ch-b" || d.ServerID != "srv1" {
		t.Fatalf("fallback %+v, want move %d to ch-b", d, seq)
	}
}

// Out of voice (kicked during the move): out of every room, the target included once the engine gets
// there with the hand-over's token.
func TestCourier_TakesAUserKickedDuringTheMoveOutOfEveryRoom(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.delay = 100 * time.Millisecond
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	if err := svc.AdminDisconnectUser(context.Background(), "mover", "moved"); err != nil {
		t.Fatalf("disconnect: %v", err)
	}

	waitFor(t, "the engine taken out of B", func() bool {
		return countIdentity(sfu.removalsIn(fixedRoomName("srv1", "ch-b")), "moved") >= 2 && !sfu.isIn("ch-b", "moved")
	})
}

// Kicked while the hand-over is being made: its token is the server's own, not the user coming back.
func TestCourier_ShouldTakeAUserKickedDuringAHandOverOutOfTheTarget(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	var kicked atomic.Bool
	svc.permResolver = &testutil.MockChannelPermResolver{
		ResolveChannelPermissionsFn: func(_ context.Context, userID, channelID string) (models.Permission, error) {
			if userID == "moved" && channelID == "ch-b" && kicked.CompareAndSwap(false, true) {
				if err := svc.AdminDisconnectUser(context.Background(), "mover", "moved"); err != nil {
					t.Errorf("disconnect: %v", err)
				}
			}
			return models.PermAll, nil
		},
	}

	move(t, svc, "ch-b")

	waitFor(t, "the courier done", func() bool { return kicked.Load() && !courierRunning(svc, "moved") })
	for _, ch := range []string{"ch-a", "ch-b"} {
		if sfu.isIn(ch, "moved") {
			t.Fatalf("the kicked user is still in %s", ch)
		}
	}
}

// Moved on while the hand-over is being made: that one is dropped, and the engine gets the newer move.
func TestCourier_ShouldKeepAUserMovedOnDuringAHandOver(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	var movedOn atomic.Bool
	svc.permResolver = &testutil.MockChannelPermResolver{
		ResolveChannelPermissionsFn: func(ctx context.Context, userID, channelID string) (models.Permission, error) {
			handingOver := ctx.Value(ctxkeys.ClientRegion) != nil // moveContext
			if handingOver && userID == "moved" && channelID == "ch-b" && movedOn.CompareAndSwap(false, true) {
				if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-c"); err != nil {
					t.Errorf("move on: %v", err)
				}
			}
			return models.PermAll, nil
		},
	}

	move(t, svc, "ch-b")

	waitFor(t, "the courier done", func() bool { return movedOn.Load() && !courierRunning(svc, "moved") })
	if !sfu.isIn("ch-c", "moved") {
		t.Fatal("the engine did not follow the newer move")
	}
}

// Kicked, then joining the target again themselves: their own connection is left alone.
func TestCourier_LeavesAKickedUserRejoiningTheTargetAlone(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.follow = false
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) >= 1 })
	if err := svc.AdminDisconnectUser(context.Background(), "mover", "moved"); err != nil {
		t.Fatalf("disconnect: %v", err)
	}
	// The disconnect's own removal from B goes first, as it does before the user can join again.
	waitFor(t, "the disconnect's removal from B", func() bool {
		return countIdentity(sfu.removalsIn(fixedRoomName("srv1", "ch-b")), "moved") >= 1
	})
	if _, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", "ch-b"); err != nil {
		t.Fatalf("token: %v", err)
	}
	sfu.moveEngine("moved", "", fixedRoomName("srv1", "ch-b")) // their own connection, before its join lands

	time.Sleep(5 * svc.courierTiming.tick)
	if !sfu.isIn("ch-b", "moved") {
		t.Fatal("their own rejoin was taken out of B")
	}
	if sfu.isIn("ch-a", "moved") {
		t.Fatal("the kicked engine was left in A")
	}
}

// A token fetched before a kick is no rejoin after it. The user asked for B's token (a join of their own
// under way, its connect in B, an earlier target) while the call is in C, then was kicked. The kick takes
// them out of C; out of voice, they must not stay in B either.
func TestCourier_TakesAUserKickedMidOwnJoinOutOfThatRoom(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.follow = false
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")
	move(t, svc, "ch-c")
	waitFor(t, "a hand-over of C", func() bool {
		sent, _ := sfu.snapshot()
		return len(sent) > 0 && decodeHandover(t, sent[len(sent)-1]).ChannelID == "ch-c"
	})
	if _, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", "ch-b"); err != nil {
		t.Fatalf("token for B: %v", err)
	}
	sfu.moveEngine("moved", fixedRoomName("srv1", "ch-a"), fixedRoomName("srv1", "ch-b"))

	if err := svc.AdminDisconnectUser(context.Background(), "mover", "moved"); err != nil {
		t.Fatalf("disconnect: %v", err)
	}

	waitFor(t, "the kicked user out of B", func() bool { return !sfu.isIn("ch-b", "moved") })
}

// Joined anew (their own join elsewhere): the courier stops; only the share the move ended goes.
func TestCourier_StopsForACallTheUserJoinedThemselves(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.follow = false
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) >= 1 })
	if err := joinWithoutApp(svc, "moved", "moved", "moved", "", "ch-c", false, false); err != nil {
		t.Fatalf("join C: %v", err)
	}

	waitFor(t, "the courier done", func() bool { return !courierRunning(svc, "moved") })
	sentThen, _ := sfu.snapshot()
	time.Sleep(3 * svc.courierTiming.resend)
	if sentNow, _ := sfu.snapshot(); len(sentNow) != len(sentThen) {
		t.Fatalf("hand-overs went on after the user's own join: %d then %d", len(sentThen), len(sentNow))
	}
	if len(sfu.eventsFor("moved", ws.OpVoiceMoveFallback)) != 0 {
		t.Fatal("the page was told to follow a move the user's own join replaced")
	}
}

// The user joins, themselves, a room the courier still watches (B, an earlier target), while a move to C
// runs: the page fetched B's token and connected, and its websocket join has not landed. The engine found
// in B is the user's own new call there; it must not be silenced, handed C or removed — not even at the
// deadline — and the page is not told to follow C. (Measured 2026-12-12: the randomized test, seed 38
// under -race, ended with the call in B and the engine in D, and no fallback.)
func TestCourier_LeavesTheUsersOwnJoinIntoAWatchedRoomAlone(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.follow = false // the engine stays where it is, so the courier keeps finding it
	svc := moveSvc(t, sfu)
	roomB := fixedRoomName("srv1", "ch-b")

	move(t, svc, "ch-b")
	move(t, svc, "ch-c")
	waitFor(t, "a hand-over of C", func() bool {
		sent, _ := sfu.snapshot()
		return len(sent) > 0 && decodeHandover(t, sent[len(sent)-1]).ChannelID == "ch-c"
	})

	// The user's own join of B: the token first, then the connect; the websocket join comes later.
	if _, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", "ch-b"); err != nil {
		t.Fatalf("token for B: %v", err)
	}
	sfu.moveEngine("moved", fixedRoomName("srv1", "ch-a"), roomB)
	sentBefore, _ := sfu.snapshot()
	updatesBefore := len(sfu.updatesIn(roomB, "moved"))

	// The test host can schedule the final tick late under load. Inspect
	// the full history after the courier stops, including deadline actions.
	waitFor(t, "courier to stop with a manual join pending", func() bool { return !courierRunning(svc, "moved") })

	sentAfter, _ := sfu.snapshot()
	for _, req := range sentAfter[len(sentBefore):] {
		if req.GetRoom() == roomB {
			t.Fatalf("handed %s over the user's own call in B", decodeHandover(t, req).ChannelID)
		}
	}
	if n := len(sfu.updatesIn(roomB, "moved")); n != updatesBefore {
		t.Fatalf("the speaking right in the user's own call in B was changed (%d updates)", n-updatesBefore)
	}
	if got := sfu.removalsIn(roomB); countIdentity(got, "moved") != 0 {
		t.Fatalf("removed the user from their own call in B: %v", got)
	}
	if !sfu.isIn("ch-b", "moved") {
		t.Fatal("the engine left the user's own call in B")
	}
	if len(sfu.eventsFor("moved", ws.OpVoiceMoveFallback)) != 0 {
		t.Fatal("the page was told to follow a move the user's own join superseded")
	}
}

// A move back to the source: the engine is already in the target, so done, and the speaking right the
// first move took is given back.
func TestCourier_GivesTheSpeakingRightBackOnAMoveBack(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.follow = false
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) >= 1 })
	move(t, svc, "ch-a")

	waitFor(t, "the courier done", func() bool { return !courierRunning(svc, "moved") })
	got := sfu.updatesIn(fixedRoomName("srv1", "ch-a"), "moved")
	if last := got[len(got)-1]; !proto.Equal(last, channelPublishPermission(false, models.PermAll)) {
		t.Fatalf("A's last permission for the user is %v, want speaking", last)
	}
	if !sfu.isIn("ch-a", "moved") {
		t.Fatal("the user was taken out of the channel they were moved back to")
	}
}

// Moves made while the engine is on its way go to wherever it went, the latest one each time:
// A→B, then B→C and C→D before it reached B, ends in D.
func TestCourier_HandsTheLatestMoveToTheEngineWhereverItWent(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.delay = 60 * time.Millisecond
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")
	waitFor(t, "the first hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	move(t, svc, "ch-c")
	move(t, svc, "ch-d")

	waitFor(t, "the engine in D and the courier done", func() bool { return sfu.isIn("ch-d", "moved") && !courierRunning(svc, "moved") })
	for _, ch := range []string{"ch-a", "ch-b", "ch-c"} {
		if sfu.isIn(ch, "moved") {
			t.Fatalf("the engine is still in %s", ch)
		}
	}
	sent, _ := sfu.snapshot()
	for _, req := range sent[1:] {
		if msg := decodeHandover(t, req); msg.ChannelID != "ch-d" {
			t.Fatalf("a later hand-over named %s; every one after the first must name the latest move", msg.ChannelID)
		}
	}
}

// Handed over over B, the move is sealed with B's passphrase as the engine holds it, though B has lost
// its own once the move emptied it.
func TestCourier_SealsWithThePassphraseOfTheRoomTheEngineIsIn(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")
	waitFor(t, "the engine in B", func() bool { return sfu.isIn("ch-b", "moved") && !courierRunning(svc, "moved") })
	svc.mu.RLock()
	bPassphrase := svc.roomPassphrases[fixedRoomName("srv1", "ch-b")]
	svc.mu.RUnlock()
	move(t, svc, "ch-c")

	waitFor(t, "the move to C over B", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 2 })
	sent, _ := sfu.snapshot()
	again := decodeHandover(t, sent[1])
	if sent[1].GetRoom() != fixedRoomName("srv1", "ch-b") || again.ChannelID != "ch-c" {
		t.Fatalf("sent %+v in %q, want the move to C over B", again, sent[1].GetRoom())
	}
	if got, err := openMovePassphrase(t, bPassphrase, again.E2EESealed, "ch-c"); err != nil || got == "" {
		t.Fatalf("the move to C does not open with B's passphrase: %q, %v", got, err)
	}
}

// Stopping the server ends the courier: nothing done after it.
func TestCourier_StopsWithTheService(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.follow = false
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) >= 1 })
	svc.Stop()
	waitFor(t, "the courier gone", func() bool { return !courierRunning(svc, "moved") })
	time.Sleep(2 * svc.courierTiming.deadline)

	if !sfu.isIn("ch-a", "moved") || len(sfu.eventsFor("moved", ws.OpVoiceMoveFallback)) != 0 {
		t.Fatal("the courier acted after Stop")
	}
}

// Its speaking right cannot be taken: out of the room at once, as a move did before hand-overs.
func TestCourier_RemovesAtOnceWhenTheSpeakingRightCannotBeTaken(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.refuseUpdate = true
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")

	waitFor(t, "the removal from A", func() bool { return countIdentity(sfu.removalsIn(fixedRoomName("srv1", "ch-a")), "moved") >= 1 })
	if sent, _ := sfu.snapshot(); len(sent) != 0 {
		t.Fatalf("sent %d hand-overs to a user still heard in A", len(sent))
	}
}

func TestCourier_RemovesAtOnceWhenTheHandOverCannotBeSent(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.refuseSend = true
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")

	waitFor(t, "the removal from A", func() bool { return countIdentity(sfu.removalsIn(fixedRoomName("srv1", "ch-a")), "moved") >= 1 })
}

// The source room's binding is released when its last member leaves; the courier still reaches the
// instance the engine is on.
func TestCourier_ReachesTheOldRoomEvenIfItWasReleased(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.follow = false
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")
	if err := leaveWithoutApp(svc, "mover"); err != nil {
		t.Fatalf("mover leaves A: %v", err)
	}
	svc.mu.RLock()
	_, stillBound := svc.channelInstances["ch-a"]
	svc.mu.RUnlock()
	if stillBound {
		t.Fatal("fixture: A should be released once its last member left")
	}

	waitFor(t, "the moved user out of A", func() bool { return !sfu.isIn("ch-a", "moved") })
}

// ── The move itself ───────────────────────────────────────────────────────────────────────────────

func TestMoveHandover_SendsTheTargetRoomToTheMovedUserOnly(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })

	sent, _ := sfu.snapshot()
	req := sent[0]
	if got := req.GetDestinationIdentities(); len(got) != 1 || got[0] != "moved" {
		t.Fatalf("destination = %v, want only the moved user", got)
	}
	if req.GetTopic() != MoveHandoverTopic || req.GetKind() != livekit.DataPacket_RELIABLE {
		t.Fatalf("topic %q kind %v", req.GetTopic(), req.GetKind())
	}
	msg := decodeHandover(t, req)
	if msg.ChannelID != "ch-b" || msg.ServerID != "srv1" || msg.ChannelName != "name-ch-b" || msg.URL != sfu.srv.URL || msg.Token == "" || msg.Seq == 0 {
		t.Fatalf("hand-over = %+v", msg)
	}
}

// The page waits for the engine only for a move the server hands to it; the event names the move.
func TestMoveHandover_ForceMoveNamesTheMoveAndThatItIsHandedOver(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")

	moves := sfu.eventsFor("moved", ws.OpVoiceForceMove)
	if len(moves) != 1 {
		t.Fatalf("got %d force moves", len(moves))
	}
	d := moves[0].Data.(ws.VoiceForceMoveData)
	svc.mu.RLock()
	seq := svc.states["moved"].MoveSeq
	svc.mu.RUnlock()
	if d.Seq != seq || !d.Handover || d.ChannelID != "ch-b" {
		t.Fatalf("force move %+v, want move %d handed over", d, seq)
	}
}

func TestMoveHandover_NumbersMovesSoTheLastOneWins(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)

	move(t, svc, "ch-b")
	waitFor(t, "the engine in B", func() bool { return sfu.isIn("ch-b", "moved") })
	move(t, svc, "ch-c")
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

	move(t, svc, "ch-b")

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

	move(t, svc, "ch-b")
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

	move(t, svc, "ch-c")
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })
	sent, _ := sfu.snapshot()
	if tokenClaims(t, decodeHandover(t, sent[0]).Token).Video.GetCanPublishData() {
		t.Error("the hand-over's own token lets the moved user send data")
	}

	for _, muted := range []bool{true, false} {
		for _, canSpeak := range []models.Permission{models.PermAll, models.PermSpeak, models.PermVideo, 0} {
			if channelPublishPermission(muted, canSpeak).CanPublishData {
				t.Errorf("server mute update (muted %v, speak %v) gives data back", muted, canSpeak)
			}
		}
	}
}

// A server mute is the member's in the whole server, stored until lifted (voice_moderation): a token for
// any of its channels leaves the microphone out. The bug this once guarded against — a switch's token
// carrying a mute while every client showed the user unmuted — cannot recur: the session in the new
// channel reads the same row (TestJoin_ShouldCarryTheStoredFlags, "a switch within the server").
func TestVoiceToken_CarriesTheStoredServerMuteInEveryChannelOfTheServer(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	store := newFakeModerationReader()
	store.set("srv1", "moved", models.VoiceModeration{ServerMuted: true})
	svc.SetVoiceModerationReader(store)

	for _, channelID := range []string{"ch-a", "ch-b"} {
		resp, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", channelID)
		if err != nil {
			t.Fatalf("token for %s: %v", channelID, err)
		}
		sources := tokenClaims(t, resp.Token).Video.CanPublishSources
		if len(sources) == 0 {
			t.Fatalf("the token for %s carries no mute", channelID)
		}
		for _, source := range sources {
			if source == "microphone" {
				t.Fatalf("the token for %s lets the microphone publish", channelID)
			}
		}
	}
}

// A server-muted user who is moved keeps the mute in the hand-over's token: it reads the stored row.
func TestMoveHandover_CarriesTheServerMuteIntoTheTarget(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	store := newFakeModerationReader()
	store.set("srv1", "moved", models.VoiceModeration{ServerMuted: true})
	svc.SetVoiceModerationReader(store)

	move(t, svc, "ch-b")
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })

	sent, _ := sfu.snapshot()
	sources := tokenClaims(t, decodeHandover(t, sent[0]).Token).Video.CanPublishSources
	if len(sources) == 0 {
		t.Fatal("the hand-over's token carries no mute")
	}
	for _, source := range sources {
		if source == "microphone" {
			t.Fatal("the hand-over's token lets a server-muted user's microphone publish")
		}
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

// Moved, then back into the old channel by a join of their own, sharing there at once: the new share is
// the new call's, not the one the move ended.
func TestCourier_LeavesTheNewCallsShareAloneWhenTheUserRejoinsTheOldChannel(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	target, _ := svc.channelGetter.GetByID(context.Background(), "ch-b")
	svc.mu.Lock()
	instance := svc.channelInstances["ch-a"]
	svc.states["moved"].MoveSeq = 0 // their own join, after a move numbered 10
	svc.mu.Unlock()
	sfu.moveEngine("moved_ss", "", fixedRoomName("srv1", "ch-a")) // their new share in A
	c := &moveCourier{userID: "moved", seq: 10, target: target, rooms: []*courierRoom{
		{serverID: "srv1", channelID: "ch-a", instanceID: instance},
	}}
	svc.mu.Lock()
	svc.couriers["moved"] = c
	svc.mu.Unlock()

	if svc.courierStep(c) {
		t.Fatal("the courier went on for a call the user joined themselves")
	}
	if !sfu.isIn("ch-a", "moved_ss") {
		t.Fatal("the new call's share was taken out of A")
	}
}

// The page reported the engine's arrival in an earlier move's channel while the courier carried the call
// on: the server answers the stale join with the call's channel. That answer was not flagged as handed
// over, so the page moved the call itself and cut the engine's own move (measured on Android 2026-12-12).
func TestMoveHandover_AnswersAStaleJoinAsHandedOverWhileTheCourierRuns(t *testing.T) {
	sfu := newHandoverSFU(t)
	sfu.follow = false
	svc := moveSvc(t, sfu)
	staleJoin := func() error {
		return svc.JoinVoice(ws.VoiceJoin{UserID: "moved", Username: "moved", ChannelID: "ch-a", Intent: ws.VoiceIntentReassert, JoinID: "j1"})
	}
	if err := staleJoin(); err != nil { // the call in A is j1
		t.Fatalf("re-assert in A: %v", err)
	}

	move(t, svc, "ch-b")
	if err := staleJoin(); err != nil {
		t.Fatalf("stale join: %v", err)
	}

	moves := sfu.eventsFor("moved", ws.OpVoiceForceMove)
	answer := moves[len(moves)-1].Data.(ws.VoiceForceMoveData)
	if answer.ChannelID != "ch-b" || !answer.Handover {
		t.Fatalf("answer %+v: want the call's channel, handed over while the courier runs", answer)
	}

	// Once the courier is done, an answer is the page's to follow at once.
	waitFor(t, "the courier done", func() bool { return !courierRunning(svc, "moved") })
	if err := staleJoin(); err != nil {
		t.Fatalf("stale join after: %v", err)
	}
	moves = sfu.eventsFor("moved", ws.OpVoiceForceMove)
	if late := moves[len(moves)-1].Data.(ws.VoiceForceMoveData); late.Handover {
		t.Fatalf("answer %+v after the courier ended: nobody hands it over, the page must move", late)
	}
}

func TestCourier_AppliedJoinDoesNotBlockTheNextMove(t *testing.T) {
	sfu := newHandoverSFU(t)
	s := moveSvc(t, sfu)
	s.mu.Lock()
	c, _ := s.courierForMoveLocked(courierMove{seq: 1, userID: "moved", target: &models.Channel{ID: "ch-b", ServerID: "srv1"}})
	s.mu.Unlock()
	if _, err := s.GenerateToken(context.Background(), "moved", "moved", "moved", "ch-c"); err != nil {
		t.Fatal(err)
	}
	if !s.courierPlanFor(c).ownJoin {
		t.Fatal("pending join must protect C")
	}
	if err := joinWithoutApp(s, "moved", "moved", "moved", "", "ch-c", false, false); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	s.states["moved"].MoveSeq = 2
	s.courierForMoveLocked(courierMove{seq: 2, userID: "moved", source: courierRoom{channelID: "ch-c", serverID: "srv1"}, target: &models.Channel{ID: "ch-b", ServerID: "srv1"}})
	s.mu.Unlock()
	if s.courierPlanFor(c).ownJoin {
		t.Fatal("completed join is blocking C to B")
	}
}

// During a handoff both rooms can report the user. The latest token belongs
// to a new manual join, although its voice_join has not reached us yet.
func TestCourier_TargetPresentDoesNotEvictNewManualJoin(t *testing.T) {
	f := newHandoverSFU(t)
	s := moveSvc(t, f)
	s.mu.Lock()
	s.states["moved"].MoveSeq = 1
	s.states["moved"].ChannelID = "ch-b"
	c, _ := s.courierForMoveLocked(courierMove{seq: 1, userID: "moved", source: courierRoom{channelID: "ch-a", serverID: "srv1"}, target: &models.Channel{ID: "ch-b", ServerID: "srv1"}})
	s.mu.Unlock()
	f.moveEngine("moved", "", fixedRoomName("srv1", "ch-b"))
	if _, err := s.GenerateToken(context.Background(), "moved", "moved", "moved", "ch-a"); err != nil {
		t.Fatal(err)
	}
	s.courierStep(c)
	if !f.isIn("ch-a", "moved") {
		t.Fatal("evicted manual join while target was still listed")
	}
}

// The writer still waiting for the user in a channel they went through must not hold up what matters where
// they are: they stayed audible in the old channel, and a mute did not land, for almost four seconds.
func TestCourier_ShouldMoveAtOnceWhileTheWriterWaitsInAnotherRoom(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.participants.Sync("srv1", "ch-d", "moved") // passed through, never connected there
	waitFor(t, "the writer waiting in ch-d", func() bool { return svc.participants.waitsFor("moved", "ch-d") })

	start := time.Now()
	move(t, svc, "ch-b")
	waitFor(t, "the engine in ch-b", func() bool { return sfu.isIn("ch-b", "moved") })

	if took := time.Since(start); took > time.Second {
		t.Fatalf("the move took %v", took)
	}
}

func TestModeration_ShouldMuteAtOnceWhileTheWriterWaitsInAnotherRoom(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	svc.participants.Sync("srv1", "ch-d", "moved")
	waitFor(t, "the writer waiting in ch-d", func() bool { return svc.participants.waitsFor("moved", "ch-d") })

	start := time.Now()
	svc.applyVoiceModeration(context.Background(), "srv1", "moved", models.VoiceModeration{ServerMuted: true})

	if took := time.Since(start); took > time.Second {
		t.Fatalf("the mute took %v", took)
	}
	updates := sfu.updatesIn(fixedRoomName("srv1", "ch-a"), "moved")
	if len(updates) == 0 || micAllowedBy(updates[len(updates)-1]) {
		t.Fatalf("the muted member may still speak: %v", updates)
	}
}
