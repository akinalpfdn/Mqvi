package services

import (
	"context"
	"errors"
	"math"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/google/uuid"
	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/livekit"
)

type testCallRooms struct {
	mu      sync.Mutex
	lookup  func(string) string
	create  func(string) error
	listed  []callRoom
	deleted []callRoom
	fail    bool
}

func (r *testCallRooms) resolve(_ context.Context, id string) (*roomCredentials, error) {
	if r.lookup != nil {
		id = r.lookup(id)
	}
	if id == "" {
		id = "west"
	}
	return &roomCredentials{InstanceID: id, URL: "wss://" + id, APIKey: "devkey", APISecret: "devsecret"}, nil
}

func (r *testCallRooms) ensure(_ context.Context, _ *roomCredentials, name string) error {
	if r.create != nil {
		return r.create(name)
	}
	return nil
}

func (r *testCallRooms) delete(_ context.Context, room callRoom) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.deleted = append(r.deleted, room)
	if r.fail {
		return errors.New("unavailable")
	}
	return nil
}
func (r *testCallRooms) list(context.Context) ([]callRoom, error) { return r.listed, nil }

type testCallSessions map[string]string

func (m testCallSessions) CallAuthSession(userID, socket string) string { return m[socket] }

func mediaFixture() (*p2pCallService, *testCallRooms) {
	s, _ := activeCallService(0)
	rooms := &testCallRooms{}
	s.rooms = rooms
	s.sessions = testCallSessions{"rcv-sess": "b", "caller-sess": "a", "new": "b", "other": "c"}
	c := s.activeCalls["x"]
	c.CallerInstanceID, c.ReceiverInstanceID = "app1", "app2"
	c.CallerAuthSessionID, c.ReceiverAuthSessionID = "a", "b"
	c.CallerEndKey = "key"
	c.CallerDeviceID = "device"
	return s, rooms
}

func TestCallMediaAccess(t *testing.T) {
	for _, tc := range []struct {
		user, app, sid, id string
		allow              bool
	}{
		{"caller", "app1", "a", "x", true}, {"rcv", "app2", "b", "x", true},
		{"third", "app1", "a", "x", false}, {"caller", "app2", "a", "x", false},
		{"rcv", "app2", "c", "x", false}, {"caller", "", "a", "x", false},
		{"caller", "app1", "", "x", false}, {"caller", "app1", "a", "ended", false},
	} {
		s, _ := mediaFixture()
		got, err := s.TokenForCall(t.Context(), tc.user, tc.id, tc.app, tc.sid)
		if !tc.allow {
			if got != nil || !errors.Is(err, pkg.ErrForbidden) {
				t.Fatalf("unexpected access for %+v: %v", tc, err)
			}
			continue
		}
		if err != nil || got.URL != "wss://west" || got.E2EEEnabled {
			t.Fatalf("media contract: %v", err)
		}
		v, err := auth.ParseAPIToken(got.Token)
		if err != nil {
			t.Fatal(err)
		}
		registered, claims, err := v.Verify("devsecret")
		if err != nil {
			t.Fatal(err)
		}
		if registered.ExpiresAt == nil || math.Abs(time.Until(registered.ExpiresAt.Time).Hours()-24) > 0.01 {
			t.Fatal("expected a 24-hour grant")
		}
		g := claims.Video
		if claims.Identity != tc.user || g.Room != "dmcall_x" || !g.RoomJoin || !g.GetCanSubscribe() || !g.GetCanPublish() || g.GetCanPublishData() || g.RoomAdmin || g.RoomCreate || len(g.CanPublishSources) != 4 {
			t.Fatal("unexpected identity or grants")
		}
		if _, _, ok := ParseRoomName(g.Room); ok {
			t.Fatal("DM room parsed as channel")
		}
		for _, src := range []livekit.TrackSource{livekit.TrackSource_MICROPHONE, livekit.TrackSource_CAMERA, livekit.TrackSource_SCREEN_SHARE, livekit.TrackSource_SCREEN_SHARE_AUDIO} {
			if !g.GetCanPublishSource(src) {
				t.Errorf("missing source %v", src)
			}
		}
	}
}

func TestCallMediaEndPaths(t *testing.T) {
	for name, end := range map[string]func(*p2pCallService){
		"end":                 func(s *p2pCallService) { s.EndCall("rcv", "app2", "", "x") },
		"cancel after answer": func(s *p2pCallService) { s.DeclineCall("caller", "app1", "", "x") },
		"block":               func(s *p2pCallService) { s.EndCallBetween("caller", "rcv") },
		"native":              func(s *p2pCallService) { s.EndCallWithKey("x", "key") },
		"disconnect":          func(s *p2pCallService) { s.HandleSessionDisconnect("caller", "caller-sess", false) },
		"keepalive expiry": func(s *p2pCallService) {
			s.graceWindow = time.Hour
			s.HandleSessionDisconnect("caller", "caller-sess", false)
			if err := s.KeepCallAlive("x", "key"); err != nil {
				t.Fatal(err)
			}
			s.endCallAfterGrace("caller", "caller-sess", "x")
		},
		"replacement": func(s *p2pCallService) {
			s.HandleSessionDisconnect("caller", "caller-sess", true)
			s.ReleaseReplacedApp("caller", "app3", "device", "")
		},
		"rollback": func(s *p2pCallService) { s.cleanupCall("x") },
	} {
		t.Run(name, func(t *testing.T) {
			s, r := mediaFixture()
			if _, err := s.TokenForCall(t.Context(), "rcv", "x", "app2", "b"); err != nil {
				t.Fatal(err)
			}
			end(s)
			if len(r.deleted) != 1 || r.deleted[0] != (callRoom{instanceID: "west", name: "dmcall_x"}) {
				t.Fatalf("deleted %v", r.deleted)
			}
			if _, err := s.TokenForCall(t.Context(), "rcv", "x", "app2", "b"); !errors.Is(err, pkg.ErrForbidden) {
				t.Fatal(err)
			}
		})
	}
}

func TestCallMediaRaces(t *testing.T) {
	s, r := mediaFixture()
	var arrivals sync.WaitGroup
	var index atomic.Int32
	arrivals.Add(2)
	r.lookup = func(id string) string {
		if id != "" {
			return id
		}
		n := index.Add(1)
		arrivals.Done()
		arrivals.Wait()
		if n == 1 {
			return "west"
		}
		return "east"
	}
	done := make(chan string, 2)
	for _, u := range []struct{ user, app, sid string }{{"caller", "app1", "a"}, {"rcv", "app2", "b"}} {
		go func() {
			grant, err := s.TokenForCall(t.Context(), u.user, "x", u.app, u.sid)
			if err != nil {
				t.Error(err)
				done <- ""
				return
			}
			done <- grant.URL
		}()
	}
	a, b := <-done, <-done
	if a == "" || a != b {
		t.Fatalf("split room: %s and %s", a, b)
	}
	r.lookup = func(id string) string { s.EndCall("rcv", "app2", "", "x"); return id }
	if _, err := s.TokenForCall(t.Context(), "caller", "x", "app1", "a"); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("issued after end")
	}
}

func TestCallMediaBusy(t *testing.T) {
	s, _ := mediaFixture()
	voice, _ := newAuthzVoiceService(t, grants{"caller:vc": models.PermViewChannel | models.PermConnectVoice, "rcv:vc": models.PermViewChannel | models.PermConnectVoice})
	s.voice = voice
	for _, id := range []string{"caller", "rcv"} {
		if err := join(voice, id, "vc"); err != nil {
			t.Fatal(err)
		}
	}
	s.activeCalls["x"].Status = models.P2PCallStatusRinging
	if _, err := s.TokenForCall(t.Context(), "caller", "x", "app1", "a"); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("ringing")
	}
	if err := s.AcceptCall("rcv", "rcv-sess", "app2", "", "x"); err != nil {
		t.Fatal(err)
	}
	if len(voice.GetChannelParticipants("vc")) != 0 {
		t.Fatal("channel voice retained")
	}
	voice.sweepLiveKitReconciliation()
	for _, id := range []string{"caller", "rcv"} {
		if voice.mayBeInRoom("srv1", id, "vc", true) {
			t.Fatal("DM participant counted as moved voice member")
		}
		if err := join(voice, id, "vc"); !errors.Is(err, ErrVoiceJoinRefused) {
			t.Fatal(err)
		}
		if _, err := voice.GenerateToken(t.Context(), id, id, "", "vc"); !errors.Is(err, pkg.ErrForbidden) {
			t.Fatal(err)
		}
	}
	if err := s.EndCall("rcv", "app2", "", "x"); err != nil {
		t.Fatal(err)
	}
	if err := join(voice, "caller", "vc"); err != nil {
		t.Fatal(err)
	}
}

func TestCallMediaRealLifecycle(t *testing.T) {
	rooms := &testCallRooms{}
	sessions := testCallSessions{"start": "a", "answer": "b", "new": "b", "other": "c"}
	s := NewP2PCallService(fakeFriendChecker{}, fakeUserGetter{}, &recordingHub{}, fakeURLSigner{}, time.Hour, rooms, sessions, nil).(*p2pCallService)
	if err := s.InitiateCall("caller", "start", "app1", "dev1", "rcv", models.P2PCallTypeVoice); err != nil {
		t.Fatal(err)
	}
	id := s.userCalls["caller"]
	t.Cleanup(func() { s.cleanupCall(id) })
	if err := s.AcceptCall("rcv", "answer", "app2", "dev2", id); err != nil {
		t.Fatal(err)
	}
	if _, err := s.TokenForCall(t.Context(), "caller", id, "app1", "a"); err != nil {
		t.Fatal(err)
	}
	if err := s.DeclineCall("rcv", "other", "dev3", id); err == nil || len(rooms.deleted) != 0 {
		t.Fatal("stale decline ended call")
	}
	if err := s.AcceptCall("rcv", "other", "app2", "dev2", id); err == nil {
		t.Fatal("foreign login reclaimed call")
	}
	if err := s.AdoptCall("rcv", "other", "new-app", "dev2", id, "app2"); err == nil {
		t.Fatal("foreign login adopted call")
	}
	s.HandleSessionDisconnect("rcv", "answer", true)
	if _, err := s.TokenForCall(t.Context(), "rcv", id, "app2", "b"); err != nil {
		t.Fatal("native refetch:", err)
	}
	if err := s.AdoptCall("rcv", "new", "new-app", "dev2", id, "app2"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.TokenForCall(t.Context(), "rcv", id, "app2", "b"); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("old page kept access")
	}
	if _, err := s.TokenForCall(t.Context(), "rcv", id, "new-app", "b"); err != nil {
		t.Fatal(err)
	}
}

func TestCallMediaSweep(t *testing.T) {
	s, r := mediaFixture()
	c := s.activeCalls["x"]
	id := uuid.NewString()
	delete(s.activeCalls, "x")
	c.ID = id
	s.activeCalls[id] = c
	s.userCalls["caller"], s.userCalls["rcv"] = id, id
	if _, err := s.TokenForCall(t.Context(), "caller", id, "app1", "a"); err != nil {
		t.Fatal(err)
	}
	room := callRoom{"west", callRoomPrefix + id}
	r.listed = []callRoom{room, {"west", "server:channel"}, {"west", "dmcall_malformed"}, {"west", "dmcall_" + id + ":channel"}, {"west", "other_" + id}}
	s.sweepCallRooms(t.Context())
	if len(r.deleted) != 0 {
		t.Fatalf("swept live or foreign rooms: %v", r.deleted)
	}
	r.fail = true
	if err := s.EndCall("caller", "app1", "device", id); err != nil {
		t.Fatal(err)
	}
	if len(r.deleted) != 1 || r.deleted[0] != room {
		t.Fatal("missing immediate delete")
	}
	r.fail = false
	s.sweepCallRooms(t.Context())
	if len(r.deleted) != 2 || r.deleted[1] != room {
		t.Fatalf("retry: %v", r.deleted)
	}
}

func TestCallMediaAcceptEndRace(t *testing.T) {
	for range 24 {
		s, r := mediaFixture()
		c := s.activeCalls["x"]
		c.Status = models.P2PCallStatusRinging
		v := &voiceService{}
		s.voice = v
		var wg sync.WaitGroup
		wg.Go(func() {
			if s.AcceptCall("rcv", "rcv-sess", "app2", "", "x") == nil {
				_, err := s.TokenForCall(t.Context(), "rcv", "x", "app2", "b")
				if err != nil && !errors.Is(err, pkg.ErrForbidden) {
					t.Error(err)
				}
			}
		})
		wg.Go(func() {
			if err := s.EndCall("caller", "app1", "device", "x"); err != nil {
				t.Error(err)
			}
		})
		wg.Wait()
		if callExists(s, "x") || len(v.dmCalls) != 0 || len(s.userCalls) != 0 {
			t.Fatal("call or reservation survived end")
		}
		// One end deletion, plus a compensating deletion only for a racing create.
		if len(r.deleted) == 2 && r.deleted[0] != r.deleted[1] {
			t.Fatal("cleanup targeted different rooms")
		}
		if len(r.deleted) > 2 || (len(r.deleted) > 0) != (c.MediaInstanceID != "") {
			t.Fatal("room cleanup did not match issuance")
		}
	}
}

type callFleet struct{ *uniqueInstanceGetter }

func (f callFleet) ListPlatformInstances(context.Context) ([]models.LiveKitInstance, error) {
	return nil, nil
}

func TestCallMediaPlatformOnly(t *testing.T) {
	voice, store := bindingHarness(t)
	rooms := NewCallRooms(callFleet{store}, voice.encryptionKey).(*platformCallRooms)
	first, err := rooms.resolve(withRegion(models.RegionUSEast), "")
	if err != nil || first.InstanceID != "lk-"+models.RegionUSEast {
		t.Fatalf("regional placement: %v", err)
	}
	second, err := rooms.resolve(withRegion(models.RegionAPSoutheast), first.InstanceID)
	if err != nil || second.InstanceID != first.InstanceID {
		t.Fatalf("lost pinned instance: %v", err)
	}
	external := store.instance("external")
	external.IsPlatformManaged = false
	if _, err := rooms.credentials(external); err == nil {
		t.Fatal("accepted self-hosted credentials")
	}
}

type localCallFleet struct {
	callFleet
	instance *models.LiveKitInstance
}

func (f localCallFleet) GetByID(context.Context, string) (*models.LiveKitInstance, error) {
	return f.instance, nil
}
func (f localCallFleet) GetPlatformInstanceForRegion(context.Context, string) (*models.LiveKitInstance, error) {
	return f.instance, nil
}

func TestCallMediaRoomServiceDeletesGrantedName(t *testing.T) {
	sfu := newRosterSFU(t)
	voice, store := bindingHarness(t)
	inst := store.instance("local")
	inst.URL = sfu.srv.URL
	s, _ := mediaFixture()
	s.rooms = NewCallRooms(localCallFleet{callFleet{store}, inst}, voice.encryptionKey)
	got, err := s.TokenForCall(t.Context(), "caller", "x", "app1", "a")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.EndCall("caller", "app1", "device", "x"); err != nil {
		t.Fatal(err)
	}
	log := sfu.callLog()
	name := tokenRoom(t, got.Token)
	if len(log) != 2 || log[0] != "CreateRoom "+name || log[1] != "DeleteRoom "+name {
		t.Fatalf("unexpected RPCs: %v", log)
	}
}

func TestCallMediaProvisioning(t *testing.T) {
	t.Run("unconfirmed rollout", func(t *testing.T) {
		s, _ := mediaFixture()
		s.rooms = nil
		if got, err := s.TokenForCall(t.Context(), "caller", "x", "app1", "a"); got != nil || !errors.Is(err, pkg.ErrForbidden) {
			t.Fatal("issued grant before rollout")
		}
	})
	t.Run("creation fails and retries pinned", func(t *testing.T) {
		s, r := mediaFixture()
		unavailable := errors.New("unavailable")
		r.create = func(string) error { return unavailable }
		if got, err := s.TokenForCall(t.Context(), "caller", "x", "app1", "a"); got != nil || !errors.Is(err, unavailable) {
			t.Fatal("issued grant after failed creation")
		}
		r.lookup = func(id string) string {
			if id != "west" {
				t.Fatal("lost binding")
			}
			return id
		}
		r.create = nil
		if _, err := s.TokenForCall(t.Context(), "rcv", "x", "app2", "b"); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("create completes after hangup", func(t *testing.T) {
		s, r := mediaFixture()
		r.create = func(name string) error {
			if name != "dmcall_x" {
				t.Fatal("wrong room")
			}
			if err := s.EndCall("caller", "app1", "device", "x"); err != nil {
				t.Fatal(err)
			}
			if len(r.deleted) != 1 {
				t.Fatal("hangup did not delete immediately")
			}
			return nil
		}
		if got, err := s.TokenForCall(t.Context(), "caller", "x", "app1", "a"); got != nil || !errors.Is(err, pkg.ErrForbidden) {
			t.Fatal("issued grant after hangup")
		}
		if len(r.deleted) != 2 || r.deleted[0] != r.deleted[1] {
			t.Fatal("orphaned late creation")
		}
	})
}

func TestCallMediaChannelRoomOnSharedPlatform(t *testing.T) {
	s, sfu := intruderHarness(t, speakingMember())
	WithExplicitPlatformRooms()(s)
	got, err := s.GenerateToken(t.Context(), "member", "member", "", "ch1")
	if err != nil {
		t.Fatal(err)
	}
	name := tokenRoom(t, got.Token)
	if log := sfu.callLog(); len(log) != 1 || log[0] != "CreateRoom "+name || name != "srv1:ch1" {
		t.Fatalf("unexpected room operations %v", log)
	}
	if _, err := s.GenerateToken(t.Context(), "other", "other", "", "ch1"); err == nil || len(sfu.callLog()) != 1 {
		t.Fatal("unauthorized user created channel")
	}
}

func TestCallMediaChannelProvisionFailureAndSelfHosting(t *testing.T) {
	s, sfu := intruderHarness(t, speakingMember())
	WithExplicitPlatformRooms()(s)
	sfu.srv.Close()
	if got, err := s.GenerateToken(t.Context(), "member", "member", "", "ch1"); err == nil || got != nil {
		t.Fatal("issued channel grant without a platform room")
	}

	// A new, customer-hosted channel must not depend on our platform RoomService.
	other, _ := newAuthzVoiceService(t, grants{"member:vc": models.PermViewChannel | models.PermConnectVoice})
	WithExplicitPlatformRooms()(other)
	getter := &selfHostedGetter{}
	getter.apiKey = other.encryptionKeyFixture(t, "devkey")
	getter.apiSecret = other.encryptionKeyFixture(t, "devsecret")
	other.livekitGetter = getter
	got, err := other.GenerateToken(t.Context(), "member", "member", "", "vc")
	if err != nil || got.URL != "wss://lk-self-hosted.test" {
		t.Fatalf("customer instance failed: %v", err)
	}
}
