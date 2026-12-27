package services

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/livekit/protocol/auth"
)

func checkShareGrant(t *testing.T, grant *models.CallMediaToken, user, room string) {
	t.Helper()
	v, err := auth.ParseAPIToken(grant.Token)
	if err != nil {
		t.Fatal(err)
	}
	registered, claims, err := v.Verify("devsecret")
	if err != nil {
		t.Fatal(err)
	}
	video := claims.Video
	if claims.Identity != user+"_ss" || video.Room != callRoomNameFor(room) || !video.RoomJoin || video.RoomCreate || video.RoomAdmin {
		t.Fatalf("wrong share grant: %+v", claims)
	}
	if video.GetCanSubscribe() || video.GetCanPublishData() || !slices.Equal(video.CanPublishSources, []string{"screen_share", "screen_share_audio"}) {
		t.Fatalf("share may do more than show a screen: %+v", video)
	}
	if left := time.Until(registered.ExpiresAt.Time); left > 4*time.Hour || left < 4*time.Hour-time.Minute {
		t.Fatalf("share grant lasts %v", left)
	}
	if grant.E2EEEnabled {
		t.Fatal("call rooms have no key")
	}
}

func (f *groupFixture) share(ctx context.Context, user, id string) (*models.CallMediaToken, error) {
	return f.calls.ScreenShareTokenForCall(ctx, user, id, "app-"+user, "sid-"+user)
}

func (f *groupFixture) mustShare(t *testing.T, user, id, room string) {
	t.Helper()
	grant, err := f.share(t.Context(), user, id)
	if err != nil {
		t.Fatal(err)
	}
	checkShareGrant(t, grant, user, room)
}

func TestCallShareAccess(t *testing.T) {
	for _, tc := range []struct {
		name, user, app, sid, id string
		status                   models.P2PCallStatus
		instance                 string
		want                     error
	}{
		{"caller", "caller", "app1", "a", "x", models.P2PCallStatusActive, "east", nil},
		{"receiver", "rcv", "app2", "b", "x", models.P2PCallStatusActive, "east", nil},
		{"outsider", "third", "app1", "a", "x", models.P2PCallStatusActive, "east", pkg.ErrForbidden},
		{"other app of the caller", "caller", "app2", "a", "x", models.P2PCallStatusActive, "east", pkg.ErrForbidden},
		{"other login session", "rcv", "app2", "c", "x", models.P2PCallStatusActive, "east", pkg.ErrForbidden},
		{"no login session", "caller", "app1", "", "x", models.P2PCallStatusActive, "east", pkg.ErrForbidden},
		{"ringing", "caller", "app1", "a", "x", models.P2PCallStatusRinging, "east", pkg.ErrForbidden},
		{"ended", "caller", "app1", "a", "ended", models.P2PCallStatusActive, "east", pkg.ErrForbidden},
		{"no media room yet", "caller", "app1", "a", "x", models.P2PCallStatusActive, "", pkg.ErrConflict},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, rooms := mediaFixture()
			logs := &captureLogger{}
			s.SetAppLogger(logs)
			rooms.create = func(string) error { t.Fatal("a share created a room"); return nil }
			call := s.activeCalls["x"]
			call.Status, call.MediaInstanceID = tc.status, tc.instance
			grant, err := s.ScreenShareTokenForCall(t.Context(), tc.user, tc.id, tc.app, tc.sid)
			if !errors.Is(err, tc.want) || (grant == nil) != (tc.want != nil) {
				t.Fatalf("grant %v, err %v, want %v", grant, err, tc.want)
			}
			if call.MediaInstanceID != tc.instance {
				t.Fatal("a share bound the call to an instance")
			}
			if refused := len(logs.screenShare()); refused != map[bool]int{false: 0, true: 1}[tc.want != nil] {
				t.Fatalf("%d refusals logged", refused)
			}
			if tc.want == nil {
				checkShareGrant(t, grant, tc.user, "x")
				if grant.URL != "wss://east" {
					t.Fatal("share left the call's instance")
				}
			}
		})
	}
}

func TestCallShareRefusedWhenCallEndsMeanwhile(t *testing.T) {
	s, rooms := mediaFixture()
	s.voice = &voiceService{}
	s.activeCalls["x"].MediaInstanceID = "west"
	rooms.lookup = func(id string) string {
		if err := s.EndCallWithKey("x", "key"); err != nil {
			t.Error(err)
		}
		return id
	}
	if grant, err := s.ScreenShareTokenForCall(t.Context(), "caller", "x", "app1", "a"); grant != nil || !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("grant after hangup: %v", err)
	}
}

func TestGroupShareNeedsOwnMediaGrant(t *testing.T) {
	f := groupCallFixture(t)
	id := f.do(t, "a", "start", "").ID
	b := f.do(t, "b", "accept", id)
	verifyGroupGrant(t, f, "a", id, b.RoomID)
	if _, err := f.share(t.Context(), "b", id); !errors.Is(err, pkg.ErrConflict) {
		t.Fatalf("share before the call's own connection: %v", err)
	}
	if _, err := f.share(t.Context(), "c", id); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("share by someone who has not joined: %v", err)
	}
	if _, err := f.calls.ScreenShareTokenForCall(t.Context(), "a", id, "other", "sid-a"); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("share from another app: %v", err)
	}
	verifyGroupGrant(t, f, "b", id, b.RoomID)
	f.mustShare(t, "b", id, b.RoomID)

	// A rotation takes the share's room away. The next one waits for the call's own new grant.
	f.calls.mu.Lock()
	f.rotateLocked(f.byID[id])
	room := f.byID[id].roomID
	f.calls.mu.Unlock()
	if _, err := f.share(t.Context(), "b", id); !errors.Is(err, pkg.ErrConflict) {
		t.Fatalf("share into a rotated room: %v", err)
	}
	verifyGroupGrant(t, f, "b", id, room)
	f.mustShare(t, "b", id, room)
}

func TestGroupShareRefusedWhenStateChangesMeanwhile(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*testing.T, *groupFixture, string, string)
		want   error
	}{
		"hangup": {func(t *testing.T, f *groupFixture, id, key string) {
			if err := f.calls.EndCallWithKey(id, key); err != nil {
				t.Error(err)
			}
		}, pkg.ErrForbidden},
		"removed from the group": {func(t *testing.T, f *groupFixture, _, _ string) {
			v := models.GroupDMVersion{GroupID: f.roster.ID, MembershipID: f.actor("a").Membership, Revision: f.roster.Revision}
			if err := f.membership.Remove(t.Context(), "a", v, "b"); err != nil {
				t.Error(err)
			}
		}, pkg.ErrForbidden},
		"room rotated": {func(_ *testing.T, f *groupFixture, id, _ string) {
			f.calls.mu.Lock()
			f.rotateLocked(f.byID[id])
			f.calls.mu.Unlock()
		}, pkg.ErrConflict},
	} {
		t.Run(name, func(t *testing.T) {
			f := groupCallFixture(t)
			id := f.do(t, "a", "start", "").ID
			b := f.do(t, "b", "accept", id)
			f.do(t, "c", "accept", id)
			verifyGroupGrant(t, f, "b", id, b.RoomID)
			f.rooms.lookup = func(instance string) string {
				tc.change(t, f, id, b.EndKey)
				return instance
			}
			if grant, err := f.share(t.Context(), "b", id); grant != nil || !errors.Is(err, tc.want) {
				t.Fatalf("grant %v, err %v, want %v", grant, err, tc.want)
			}
			f.rooms.lookup = nil
		})
	}
}

func TestGroupLeaveRemovesShare(t *testing.T) {
	for _, failing := range []string{"", "b", "b_ss"} {
		t.Run("failing="+failing, func(t *testing.T) {
			f := groupCallFixture(t)
			id := f.do(t, "a", "start", "").ID
			b := f.do(t, "b", "accept", id)
			f.do(t, "c", "accept", id)
			verifyGroupGrant(t, f, "b", id, b.RoomID)
			f.mustShare(t, "b", id, b.RoomID)
			var removed []string
			f.rooms.removeFn = func(_ context.Context, _ callRoom, identity string) error {
				if identity == failing {
					return errors.New("unavailable")
				}
				removed = append(removed, identity)
				return nil
			}
			f.calls.mu.Lock()
			c := f.byID[id]
			f.leaveLocked(c, c.peers["b"], leftCall)
			d := c.departures["b"]
			f.calls.mu.Unlock()
			waitForRemoval(t, d.done)
			state, err := f.State(t.Context(), "a", "")
			if err != nil {
				t.Fatal(err)
			}
			if rotated := state.RoomID != b.RoomID; rotated != (failing != "") {
				t.Fatalf("rotated=%v with failing removal %q", rotated, failing)
			}
			if failing == "" && !slices.Equal(removed, []string{"b", "b_ss"}) {
				t.Fatalf("removed %v", removed)
			}
		})
	}
}

// The share of someone who hung up comes back on its old token, by webhook and by sweep alone.
func TestGroupShareReturnsAfterLeave(t *testing.T) {
	for _, webhook := range []bool{true, false} {
		t.Run(map[bool]string{true: "webhook", false: "sweep"}[webhook], func(t *testing.T) {
			f := groupCallFixture(t)
			id := f.do(t, "a", "start", "").ID
			b := f.do(t, "b", "accept", id)
			f.do(t, "c", "accept", id)
			verifyGroupGrant(t, f, "b", id, b.RoomID)
			f.mustShare(t, "b", id, b.RoomID)
			f.do(t, "b", "leave", id)
			f.waitDeparture(t, id, "b")
			room := callRoom{"west", callRoomNameFor(b.RoomID)}
			f.rooms.listed, f.rooms.occupants = []callRoom{room}, []string{"a", "c", "b_ss"}
			if webhook {
				f.CheckGroupParticipant(b.RoomID, "b_ss")
			} else {
				f.calls.sweepCallRooms(t.Context())
			}
			select {
			case old := <-f.calls.roomDeletes:
				if old != room {
					t.Fatalf("wrong room retired: %v", old)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("a former participant still shows their screen")
			}
		})
	}
}

// Back in the call from another device, with the first device's share reconnecting.
func TestGroupOldShareRemovedAloneAfterRejoin(t *testing.T) {
	f := groupCallFixture(t)
	id := f.do(t, "a", "start", "").ID
	b := f.do(t, "b", "accept", id)
	f.do(t, "c", "accept", id)
	verifyGroupGrant(t, f, "b", id, b.RoomID)
	f.mustShare(t, "b", id, b.RoomID)
	f.do(t, "b", "leave", id)
	f.waitDeparture(t, id, "b")
	f.do(t, "b", "join", id)
	verifyGroupGrant(t, f, "b", id, b.RoomID)

	started, release := make(chan string, 4), make(chan struct{})
	f.rooms.removeFn = func(_ context.Context, _ callRoom, identity string) error {
		started <- identity
		<-release
		return nil
	}
	f.rooms.occupants = []string{"a", "b", "b_ss", "c"}
	f.CheckGroupParticipant(b.RoomID, "b_ss")
	select {
	case identity := <-started:
		if identity != "b_ss" {
			t.Fatalf("removed %s", identity)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("the old device's screen stayed in the call")
	}

	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Millisecond)
	defer cancel()
	if _, err := f.share(ctx, "b", id); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("new share crossed the old one's removal: %v", err)
	}
	close(release)
	f.mustShare(t, "b", id, b.RoomID)

	// Granted in this visit now, so the same checks leave it alone.
	f.CheckGroupParticipant(b.RoomID, "b_ss")
	f.rooms.listed = []callRoom{{"west", callRoomNameFor(b.RoomID)}}
	f.calls.sweepCallRooms(t.Context())
	if len(started) != 0 || len(f.calls.roomDeletes) != 0 {
		t.Fatal("a current share was removed or the room rotated")
	}
}

// Leaving while the old share's removal is in flight must still remove both, and free every waiter.
func TestGroupLeaveDuringOldShareRemoval(t *testing.T) {
	f := groupCallFixture(t)
	id := f.do(t, "a", "start", "").ID
	b := f.do(t, "b", "accept", id)
	f.do(t, "c", "accept", id)
	verifyGroupGrant(t, f, "b", id, b.RoomID)
	f.do(t, "b", "leave", id)
	f.waitDeparture(t, id, "b")
	f.do(t, "b", "join", id)

	release, removed := make(chan struct{}), make(chan string, 4)
	f.rooms.removeFn = func(_ context.Context, _ callRoom, identity string) error {
		removed <- identity
		<-release
		return nil
	}
	f.calls.mu.Lock()
	c := f.byID[id]
	f.removeLocked(c, "b", "b_ss")
	first := c.departures["b"]
	f.leaveLocked(c, c.peers["b"], leftCall)
	second := c.departures["b"]
	f.calls.mu.Unlock()
	if first == second {
		t.Fatal("leaving relied on a removal that covers only the share")
	}
	close(release)
	waitForRemoval(t, first.done)
	waitForRemoval(t, second.done)
	close(removed)
	var got []string
	for identity := range removed {
		got = append(got, identity)
	}
	slices.Sort(got)
	if !slices.Equal(got, []string{"b", "b_ss", "b_ss"}) {
		t.Fatalf("removed %v", got)
	}
}

func TestCallShareStop_ShouldBeLoggedWithItsCall(t *testing.T) {
	logs := &captureLogger{}
	s := &P2PCallService{}
	s.RecordCallShareStop("u", "c", "mobile", "start_failed", "", 0) // no logger yet
	s.SetAppLogger(logs)
	s.RecordCallShareStop("u", "c", "mobile", "start_failed", "no capture", 0)
	s.RecordCallShareStop("u", "c", "mobile", "track_ended", "", models.ScreenShareShortLivedMs)

	got := logs.screenShare()
	if len(got) != 2 || got[0].level != models.LogLevelWarn || got[1].level != models.LogLevelInfo {
		t.Fatalf("logged %+v", got)
	}
	m := got[0].metadata
	if m["call_id"] != "c" || m["engine"] != "mobile" || m["reason"] != "start_failed" || m["detail"] != "no capture" {
		t.Fatalf("metadata %v", m)
	}
	if _, ok := m["channel_id"]; ok {
		t.Fatal("a call was logged as a channel")
	}
}

func TestCallShareFallback_ShouldBeLoggedWithItsCall(t *testing.T) {
	logs := &captureLogger{}
	s := &P2PCallService{}
	s.RecordCallShareFallback("u", "c", "smooth", "helper_failed", "") // no logger yet
	s.SetAppLogger(logs)
	s.RecordCallShareFallback("u", "c", "smooth", "helper_failed", "no encoder")

	got := logs.screenShare()
	if len(got) != 1 || got[0].level != models.LogLevelWarn || got[0].message != "smooth capture fell back to sharp: helper_failed" {
		t.Fatalf("logged %+v", got)
	}
	if m := got[0].metadata; m["call_id"] != "c" || m["channel_id"] != "" || m["detail"] != "no encoder" || m["fell_back_to"] != "sharp" {
		t.Fatalf("metadata %v", m)
	}
}
