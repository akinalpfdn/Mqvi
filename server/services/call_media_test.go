package services

import (
	"context"
	"errors"
	"math"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/google/uuid"
	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/livekit"
)

type testCallRooms struct {
	mu        sync.Mutex
	lookup    func(string) string
	create    func(string) error
	onExists  func(string) error
	listed    []callRoom
	deleted   []callRoom
	fail      bool
	removeFn  func(context.Context, callRoom, string) error
	occupants []string
	missing   bool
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

func (r *testCallRooms) removeParticipant(ctx context.Context, room callRoom, user string) error {
	if r.removeFn != nil {
		return r.removeFn(ctx, room, user)
	}
	return nil
}
func (r *testCallRooms) participants(context.Context, callRoom) ([]string, error) {
	return r.occupants, nil
}
func (r *testCallRooms) exists(_ context.Context, _ *roomCredentials, name string) (bool, error) {
	if r.onExists != nil {
		return true, r.onExists(name)
	}
	return !r.missing, nil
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
func (r *testCallRooms) list(context.Context) ([]callRoom, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.listed, nil
}

type testCallSessions map[string]string

func (m testCallSessions) CallAuthSession(userID, socket string) string { return m[socket] }

// CallSocket names the app and device after the socket, for a socket signed in as sid.
func (m testCallSessions) CallSocket(_, socket, sid string) (string, string) {
	if sid == "" || m[socket] != sid {
		return "", ""
	}
	return socket + "-app", socket + "-device"
}

func mediaFixture() (*P2PCallService, *testCallRooms) {
	s, _ := activeCallService(0)
	rooms := &testCallRooms{}
	s.rooms = rooms
	s.roomDeletes = make(chan callRoom, roomDeleteQueueSize)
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
	for name, end := range map[string]func(*P2PCallService){
		"end":                 func(s *P2PCallService) { s.EndCall("rcv", "app2", "", "x") },
		"cancel after answer": func(s *P2PCallService) { s.DeclineCall("caller", "app1", "", "x") },
		"block":               func(s *P2PCallService) { s.EndCallBetween("caller", "rcv") },
		"native":              func(s *P2PCallService) { s.EndCallWithKey("x", "key") },
		"disconnect":          func(s *P2PCallService) { s.HandleSessionDisconnect("caller", "caller-sess", false) },
		"keepalive expiry": func(s *P2PCallService) {
			s.graceWindow = time.Hour
			s.HandleSessionDisconnect("caller", "caller-sess", false)
			if err := s.KeepCallAlive("x", "key"); err != nil {
				t.Fatal(err)
			}
			s.endCallAfterGrace("caller", "caller-sess", "x")
		},
		"replacement": func(s *P2PCallService) {
			s.HandleSessionDisconnect("caller", "caller-sess", true)
			s.ReleaseReplacedApp("caller", "app3", "device", "")
		},
		"rollback": func(s *P2PCallService) { s.cleanupCall("x") },
	} {
		t.Run(name, func(t *testing.T) {
			s, r := mediaFixture()
			if _, err := s.TokenForCall(t.Context(), "rcv", "x", "app2", "b"); err != nil {
				t.Fatal(err)
			}
			end(s)
			drainRoomDeletes(t, s)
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
	s := NewP2PCallService(fakeFriendChecker{}, fakeUserGetter{}, &recordingHub{}, fakeURLSigner{}, time.Hour, rooms, sessions, nil, nil)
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
	if err := s.DeclineCall("rcv", "other", "dev3", id); err == nil || len(s.roomDeletes) != 0 || len(rooms.deleted) != 0 {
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
	drainRoomDeletes(t, s)
	if len(r.deleted) != 1 || r.deleted[0] != room {
		t.Fatal("missing immediate delete")
	}
	r.fail = false
	s.sweepCallRooms(t.Context())
	if len(r.deleted) != 2 || r.deleted[1] != room {
		t.Fatalf("retry: %v", r.deleted)
	}
}

func TestCallMediaRecreatedRoom(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		rooms := &testCallRooms{}
		s := NewP2PCallService(nil, nil, nil, nil, 0, rooms, nil, nil, nil)
		g := NewGroupCalls(nil, s, nil, nil)
		dm, group, retired := uuid.NewString(), uuid.NewString(), uuid.NewString()
		s.activeCalls[dm] = &models.P2PCall{Status: models.P2PCallStatusActive, MediaInstanceID: "west"}
		g.byRoom[group] = &groupCall{instance: "west", peers: map[string]*groupPeer{"user": {}}}
		go s.RunCallRoomSweep(ctx)
		synctest.Wait() // Startup sweep saw an empty fleet.
		orphan := callRoom{"west", callRoomNameFor(retired)}
		rooms.mu.Lock()
		rooms.listed = []callRoom{orphan, {"west", callRoomNameFor(dm)}, {"west", callRoomNameFor(group)}, {"west", "server:channel"}}
		rooms.mu.Unlock()
		checkDeletes := func(want int) {
			t.Helper()
			synctest.Wait()
			rooms.mu.Lock()
			defer rooms.mu.Unlock()
			if len(rooms.deleted) != want {
				t.Fatalf("want %d orphan deletions, got %v", want, rooms.deleted)
			}
			for _, room := range rooms.deleted {
				if room != orphan {
					t.Fatalf("deleted live or foreign room: %v", room)
				}
			}
		}
		g.CheckGroupParticipant(dm, "user")
		g.CheckGroupParticipant(group, "user")
		time.Sleep(2 * time.Second)
		checkDeletes(0)
		for range 10 {
			g.CheckGroupParticipant(retired, "user")
		}
		time.Sleep(3 * time.Second)
		checkDeletes(1)
		// Simulate another replay with no webhook at all.
		time.Sleep(26 * time.Second)
		checkDeletes(2)
	})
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
		drainRoomDeletes(t, s)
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

func mustCallRooms(t *testing.T, store CallInstanceStore, key []byte) CallRooms {
	t.Helper()
	rooms, err := NewCallRooms(t.Context(), store, key)
	if err != nil {
		t.Fatal(err)
	}
	return rooms
}

func TestCallMediaPlatformOnly(t *testing.T) {
	voice, store := bindingHarness(t)
	rooms := mustCallRooms(t, callFleet{store}, voice.encryptionKey).(*platformCallRooms)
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
	s.rooms = mustCallRooms(t, localCallFleet{callFleet{store}, inst}, voice.encryptionKey)
	got, err := s.TokenForCall(t.Context(), "caller", "x", "app1", "a")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.EndCall("caller", "app1", "device", "x"); err != nil {
		t.Fatal(err)
	}
	drainRoomDeletes(t, s)
	log := sfu.callLog()
	name := tokenRoom(t, got.Token)
	if len(log) != 2 || log[0] != "CreateRoom "+name || log[1] != "DeleteRoom "+name {
		t.Fatalf("unexpected RPCs: %v", log)
	}
}

func TestCallMediaProvisioning(t *testing.T) {
	t.Run("no usable platform", func(t *testing.T) {
		s, _ := mediaFixture()
		s.rooms = nil
		if got, err := s.TokenForCall(t.Context(), "caller", "x", "app1", "a"); got != nil || !errors.Is(err, pkg.ErrForbidden) {
			t.Fatal("issued grant without a platform")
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
			drainRoomDeletes(t, s)
			if len(r.deleted) != 1 {
				t.Fatal("hangup did not delete immediately")
			}
			return nil
		}
		if got, err := s.TokenForCall(t.Context(), "caller", "x", "app1", "a"); got != nil || !errors.Is(err, pkg.ErrForbidden) {
			t.Fatal("issued grant after hangup")
		}
		drainRoomDeletes(t, s)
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

func TestCallLoginRotation(t *testing.T) {
	for _, side := range []struct{ user, app, sid string }{{"caller", "app1", "a"}, {"rcv", "app2", "b"}} {
		t.Run(side.user, func(t *testing.T) {
			s, _ := mediaFixture()
			s.sessions = testCallSessions{"new-socket": "replacement", "old-socket": side.sid}
			s.RetagCallSession(side.user, "sibling", "replacement")
			s.RetagCallSession("stranger", side.sid, "replacement")
			if _, err := s.CallListeners(side.user, "x", side.app, side.sid); err != nil {
				t.Fatal("wrong session transferred")
			}
			s.RetagCallSession(side.user, side.sid, "replacement")
			s.RetagCallSession(side.user, side.sid, "stale")
			if _, err := s.TokenForCall(t.Context(), side.user, "x", side.app, side.sid); !errors.Is(err, pkg.ErrForbidden) {
				t.Fatal("old login kept media access")
			}
			if _, err := s.CallListeners(side.user, "x", side.app, side.sid); !errors.Is(err, pkg.ErrForbidden) {
				t.Fatal("old login kept sound access")
			}
			if err := s.ResumeCall(side.user, "old-socket", side.app, "x"); err == nil {
				t.Fatal("old login resumed")
			}
			if err := s.ResumeCall(side.user, "new-socket", side.app, "x"); err != nil {
				t.Fatal(err)
			}
			if _, err := s.CallListeners(side.user, "x", side.app, "replacement"); err != nil {
				t.Fatal(err)
			}
			if _, err := s.TokenForCall(t.Context(), side.user, "x", side.app, "replacement"); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestCallLoginRotationDuringRing(t *testing.T) {
	s, _ := mediaFixture()
	c := s.activeCalls["x"]
	c.Status, c.ReceiverAuthSessionID = models.P2PCallStatusRinging, ""
	s.RetagCallSession("caller", "a", "current")
	s.RetagCallSession("rcv", "b", "other")
	if c.ReceiverAuthSessionID != "" {
		t.Fatal("rotation accepted an unanswered call")
	}
	if err := s.AcceptCall("rcv", "rcv-sess", "app2", "dev", "x"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.TokenForCall(t.Context(), "caller", "x", "app1", "current"); err != nil {
		t.Fatal(err)
	}
	s.cleanupCall("x")
	s.RetagCallSession("caller", "current", "next")
	if len(s.activeCalls) != 0 {
		t.Fatal("ended call restored")
	}
}

// These unit tests run without the background sweep. Execute pending RPCs
// synchronously to check exactly which rooms a lifecycle transition queued.
func drainRoomDeletes(t *testing.T, s *P2PCallService) {
	t.Helper()
	for len(s.roomDeletes) > 0 {
		s.closeCallRoom(t.Context(), <-s.roomDeletes)
	}
}

type stalledCallRooms struct {
	*testCallRooms
	started chan callRoom
}

func (r stalledCallRooms) delete(ctx context.Context, room callRoom) error {
	select {
	case r.started <- room:
	case <-ctx.Done():
		return ctx.Err()
	}
	<-ctx.Done()
	return ctx.Err()
}

func TestCallRoomDeleteDoesNotBlockHangup(t *testing.T) {
	s, r := mediaFixture()
	started := make(chan callRoom, 1)
	s.rooms = stalledCallRooms{r, started}
	if _, err := s.TokenForCall(t.Context(), "caller", "x", "app1", "a"); err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.RunCallRoomSweep(ctx)
	}()
	ended := make(chan error, 1)
	go func() { ended <- s.EndCall("caller", "app1", "device", "x") }()
	select {
	case err := <-ended:
		if err != nil || callExists(s, "x") {
			t.Fatalf("hangup failed: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("hangup waited on LiveKit")
	}
	select {
	case room := <-started:
		if room.name != "dmcall_x" || room.instanceID != "west" {
			t.Fatalf("unexpected room: %v", room)
		}
	case <-time.After(time.Second):
		t.Fatal("delete did not start")
	}
	stop()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("shutdown did not cancel in-flight deletion")
	}
}

func TestCallRoomDeleteOverflowFallsBackToSweep(t *testing.T) {
	s, r := mediaFixture()
	s.roomDeletes = make(chan callRoom, 1)
	s.scheduleRoomDelete(callRoom{instanceID: "west", name: "dmcall_busy"})
	orphan := callRoom{instanceID: "west", name: callRoomNameFor(uuid.NewString())}
	r.listed = []callRoom{orphan}
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.scheduleRoomDelete(orphan)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("full queue blocked hangup")
	}
	s.sweepCallRooms(t.Context())
	if len(r.deleted) != 1 || r.deleted[0] != orphan {
		t.Fatal("sweep did not recover overflow")
	}
}

func TestCallRejectsMissingOwnerBeforeVoice(t *testing.T) {
	for _, tc := range []struct{ socket, app string }{{"lost", "app"}, {"connected", ""}} {
		t.Run(tc.socket, func(t *testing.T) {
			hub := &recordingHub{}
			s := NewP2PCallService(fakeFriendChecker{}, fakeUserGetter{}, hub, fakeURLSigner{}, time.Hour,
				&testCallRooms{}, testCallSessions{"connected": "a", "answer": "b"}, nil, nil)
			err := s.InitiateCall("caller", tc.socket, tc.app, "device", "rcv", models.P2PCallTypeVoice)
			if err == nil || len(s.userCalls) != 0 || len(s.activeCalls) != 0 || len(s.ringTimers) != 0 {
				t.Fatal("unbound caller reserved a call")
			}
			if err := s.InitiateCall("caller", "connected", "app", "device", "rcv", models.P2PCallTypeVoice); err != nil {
				t.Fatal(err)
			}
			id := s.userCalls["caller"]
			defer s.cleanupCall(id)
			v, _ := bindingHarness(t)
			s.voice = v
			err = s.AcceptCall("rcv", tc.socket, tc.app, "device", id)
			if err == nil || s.activeCalls[id].Status != models.P2PCallStatusRinging || len(v.dmCalls) != 0 {
				t.Fatal("unbound receiver took voice ownership")
			}
			if err := s.AcceptCall("rcv", "answer", "other-app", "other-device", id); err != nil {
				t.Fatal(err)
			}
		})
	}
}
