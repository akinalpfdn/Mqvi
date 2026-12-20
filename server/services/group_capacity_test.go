package services

import (
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
)

func fullGroup(t *testing.T) (*groupFixture, []string) {
	t.Helper()
	friends := make([]string, models.GroupDMMaxMembers-1)
	for i := range friends {
		friends[i] = fmt.Sprintf("friend-%02d", i)
	}
	return groupWithFriends(t, friends), friends
}

func TestGroupCallCapacityAndRestart(t *testing.T) {
	f, friends := fullGroup(t)
	s, ctx := f.calls, t.Context()
	repo := repository.NewSQLitePushTokenRepo(f.db)
	register := NewPushTokenService(repo)
	for _, user := range friends {
		sid := "sid-" + user
		if _, err := f.db.Exec("INSERT INTO sessions(id,user_id,token_hash,expires_at) VALUES(?,?,?,datetime('now','+1 hour'))", sid, user, user); err != nil {
			t.Fatal(err)
		}
		for _, capable := range []bool{true, false} {
			device := fmt.Sprintf("%s-%t", user, capable)
			_, err := register.RegisterToken(ctx, user, sid, &models.RegisterPushTokenRequest{
				Token: device, Platform: "android", TokenType: "fcm", DeviceID: device, GroupDMs: true, GroupCalls: capable,
			})
			if err != nil {
				t.Fatal(err)
			}
		}
	}
	s.actions = NewRingActions(repo, repository.NewSQLiteSessionRepo(f.db))
	s.userGetter = fakeUserGetter{}
	sink := &recordingFCM{sent: make(chan struct{}, 2*len(friends))}
	f.push = NewPushService(sink, disabledAPNs{}, repo, fakeUsers{}, nil, nil, testPushConfig(0), s.actions, nil)
	began := time.Now()
	start := f.do(t, "a", "start", "")
	deadline := time.NewTimer(10 * time.Second)
	defer deadline.Stop()
	for range friends {
		select {
		case <-sink.sent:
		case <-deadline.C:
			t.Fatalf("only %d rings", len(sink.dataMessages()))
		}
	}
	wave := sink.dataMessages()
	t.Logf("%d test pushes in %v", len(wave), time.Since(began))
	if len(wave) != len(friends) {
		t.Fatal("unexpected ring count")
	}
	var wg sync.WaitGroup
	answers := make([]*NotificationAnswer, len(wave))
	began = time.Now()
	for i, m := range wave {
		wg.Go(func() {
			answer, err := s.RespondToRing(ctx, m.Data["ring_id"], m.Data["ring_key"], true)
			if err != nil || answer == nil || answer.GroupCallID != start.ID || answer.Token == "" || answer.RejoinKey == "" {
				t.Errorf("invalid answer %d: %v", i, err)
				return
			}
			answers[i] = answer
		})
	}
	wg.Wait()
	if t.Failed() {
		return
	}
	t.Logf("%d concurrent answers in %v", len(wave), time.Since(began))
	before, err := f.State(ctx, "a", "")
	if err != nil || len(before.Participants) != models.GroupDMMaxMembers || before.RoomID == "" || len(f.rings) != 0 || len(sink.dataMessages()) != len(friends) {
		t.Fatalf("unexpected audience or leftover rings: %v", err)
	}
	verifyGroupGrant(t, f, "a", start.ID, before.RoomID)
	f.do(t, "a", "leave", start.ID)
	if _, err := f.Rejoin(ctx, start.ID, start.RejoinKey); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("departed caller rejoined")
	}
	began = time.Now()
	for _, a := range answers {
		wg.Go(func() {
			grant, err := f.Rejoin(ctx, start.ID, a.RejoinKey)
			if err != nil || grant == nil || grant.Token == "" {
				t.Errorf("survivor could not rejoin: %v", err)
			}
		})
	}
	wg.Wait()
	t.Logf("%d parallel room refreshes in %v", len(answers), time.Since(began))
	f.waitDeparture(t, start.ID, "a")
	after, err := f.State(ctx, friends[0], "")
	if err != nil || after.RoomID == "" || after.RoomID != before.RoomID || len(after.Participants) != len(friends) {
		t.Fatal("normal departure interrupted survivors")
	}
	if err := f.membership.Remove(ctx, "a", models.GroupDMVersion{GroupID: f.roster.ID, MembershipID: f.actor("a").Membership, Revision: f.roster.Revision}, friends[1]); err != nil {
		t.Fatal(err)
	}
	after, err = f.State(ctx, friends[0], "")
	if err != nil || after.RoomID == "" || after.RoomID == before.RoomID || len(after.Participants) != len(friends)-1 {
		t.Fatal("member removal did not isolate remaining peers")
	}
	// Restart with the same database and a fresh in-memory registry.
	next, rooms := mediaFixture()
	fresh := NewGroupCalls(f.db, next, groupSockets{}, nil)
	if _, err := fresh.Rejoin(ctx, start.ID, answers[0].RejoinKey); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("stale key survived restart")
	}
	rooms.listed = []callRoom{{"west", callRoomNameFor(before.RoomID)}, {"west", callRoomNameFor(after.RoomID)}, {"west", "server:channel"}}
	next.sweepCallRooms(ctx)
	if len(rooms.deleted) != 2 || rooms.deleted[0] != rooms.listed[0] || rooms.deleted[1] != rooms.listed[1] {
		t.Fatal("restart sweep did not isolate abandoned group rooms")
	}
}

func TestGroupDMCapacityReceipts(t *testing.T) {
	f, friends := fullGroup(t)
	ctx := t.Context()
	msg, _, err := f.chat.Send(ctx, "a", f.roster.ID, models.SendGroupMessage{MembershipID: f.actor("a").Membership, ClientNonce: "capacity-1", Content: "Hello"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	began := time.Now()
	for _, u := range friends {
		wg.Go(func() {
			for _, read := range []bool{false, true} {
				if err := f.chat.Acknowledge(ctx, f.actor(u), msg.ID, read); err != nil {
					t.Error(err)
					return
				}
			}
		})
	}
	wg.Wait()
	t.Logf("%d delivery and read updates in %v", 2*len(friends), time.Since(began))
	page, err := f.chat.History(ctx, "a", f.roster.ID, models.GroupPageQuery{})
	if err != nil || len(page.Receipts) != models.GroupDMMaxMembers {
		t.Fatalf("missing receipts: %v", err)
	}
	for _, mark := range page.Receipts {
		if mark.UserID != "a" && (mark.Read != msg.Seq || mark.Delivered != msg.Seq) {
			t.Errorf("missing read for %s", mark.UserID)
		}
	}
}
