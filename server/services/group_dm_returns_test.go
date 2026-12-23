package services_test

import (
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/ws"
)

func (x *groupFixture) index(user string) []models.GroupDMIndexItem {
	x.t.Helper()
	page, err := x.service.List(x.ctx, user, "")
	x.check(err, nil)
	return page.Items
}

func (x *groupFixture) invite(sender, friend string) string {
	x.t.Helper()
	ids, err := x.service.Add(x.ctx, sender, x.version(sender), []string{friend})
	x.check(err, nil)
	items := x.index(friend)
	if !slices.Equal(ids, []string{friend}) || len(items) != 1 || items[0].InvitationID == "" || items[0].MembershipID != "" ||
		items[0].InvitedBy != sender || items[0].Revision != 0 {
		x.t.Fatalf("return invitation: %v %+v", ids, items)
	}
	return items[0].InvitationID
}

func TestGroupDMReturnConsentAndAudience(t *testing.T) {
	x := newGroupFixture(t)
	var audiences [][]string
	hub := &testutil.MockBroadcaster{BroadcastToUsersFn: func(ids []string, event ws.Event) {
		if event.Op != ws.OpGroupDMSync || event.Data != nil {
			t.Fatalf("unexpected event: %+v", event)
		}
		audiences = append(audiences, ids)
	}}
	x.service = services.NewGroupDMMembership(x.DB, x.repo, hub, nil)
	s, ctx := x.service, x.ctx
	x.create()
	old := x.version("b")
	x.check(s.Leave(ctx, "b", old), nil)
	if len(audiences) != 2 || !slices.Equal(audiences[1], []string{"a", "b", "c"}) || len(x.index("b")) != 0 {
		t.Fatalf("bad leave audience: %v", audiences)
	}
	token := x.invite("a", "b")
	_, err := s.Get(ctx, "b", x.groupID)
	x.check(err, pkg.ErrNotFound)
	x.check(s.Respond(ctx, "e", token, true), pkg.ErrNotFound)
	if len(audiences) != 3 || !slices.Equal(audiences[2], []string{"a", "c", "b"}) {
		t.Fatalf("bad invitation audience: %v", audiences)
	}
	x.check(s.Respond(ctx, "b", token, false), nil)
	next := x.invite("a", "b")
	x.check(s.Respond(ctx, "b", token, true), pkg.ErrNotFound)
	x.check(s.Respond(ctx, "b", next, true), nil)
	x.check(s.Respond(ctx, "b", next, true), pkg.ErrNotFound)
	if v := x.version("b"); v.MembershipID == old.MembershipID || v.MembershipID != x.index("b")[0].MembershipID {
		t.Fatal("stale rejoin")
	}
	if len(audiences) != 6 || !slices.Equal(audiences[5], []string{"b", "a", "c"}) {
		t.Fatalf("unexpected recipients: %v", audiences)
	}
}

func TestGroupDMReturnRevocation(t *testing.T) {
	for _, action := range []string{"demote", "remove", "unfriend", "block", "delete", "transfer"} {
		t.Run(action, func(t *testing.T) {
			x := newGroupFixture(t)
			x.create()
			s, ctx := x.service, x.ctx
			x.friend("b", "c")
			x.check(s.SetAdmin(ctx, "a", x.version("a"), "b", true), nil)
			x.check(s.Leave(ctx, "c", x.version("c")), nil)
			token := x.invite("b", "c")
			switch action {
			case "demote":
				x.check(s.SetAdmin(ctx, "a", x.version("a"), "b", false), nil)
			case "remove":
				x.check(s.Remove(ctx, "a", x.version("a"), "b"), nil)
			case "unfriend":
				x.exec(`DELETE FROM friendships WHERE id='b-c'`)
			case "block":
				x.exec(`INSERT INTO friendships(id,user_id,friend_id,status) VALUES('block','c','b','blocked')`)
			case "delete":
				deletion, err := repository.NewSQLiteUserRepo(x.DB).HardDeleteUser(ctx, "b", false)
				x.check(err, nil)
				if !slices.Contains(deletion.GroupPeers, "a") || !slices.Contains(deletion.GroupPeers, "c") {
					t.Fatalf("missing recipients: %v", deletion.GroupPeers)
				}
			case "transfer":
				x.check(s.Transfer(ctx, "a", x.version("a"), "b"), nil)
				x.check(s.Transfer(ctx, "b", x.version("b"), "a"), nil)
			}
			if len(x.index("c")) != 0 {
				t.Fatal("withdrawn invitation still visible")
			}
			if err := s.Respond(ctx, "c", token, true); !errors.Is(err, pkg.ErrNotFound) && !errors.Is(err, pkg.ErrForbidden) {
				t.Fatalf("revoked grant: %v", err)
			}
			if _, ok := x.roster("a").Member("c"); ok {
				t.Fatal("unauthorized readmission")
			}
		})
	}
}

func TestGroupDMBlockOnlyBetweenAddingFriends(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	x.exec(`INSERT INTO friendships(id,user_id,friend_id,status) VALUES('block','d','b','blocked')`)
	x.check(x.add(x.ctx, "a", x.version("a"), []string{"d"}), nil)
	x.check(x.service.UpdateInfo(x.ctx, "b", x.version("b"), services.GroupInfoUpdate{Name: "new"}), pkg.ErrForbidden)
	x.check(x.service.UpdateInfo(x.ctx, "a", x.version("a"), services.GroupInfoUpdate{Name: "new", Description: "first\nsecond"}), nil)
	if g := x.roster("d"); g.Name != "new" || g.Description != "first\nsecond" || len(g.Members) != 4 {
		t.Fatalf("group: %+v", g)
	}
}

func TestGroupDMFullGroupKeepsReturnPending(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	x.check(x.service.Leave(x.ctx, "b", x.version("b")), nil)
	token := x.invite("a", "b")
	var friends []string
	for range models.GroupDMMaxMembers - 2 {
		u := x.User("")
		x.friend("a", u)
		friends = append(friends, u)
	}
	x.check(x.add(x.ctx, "a", x.version("a"), friends), nil)
	x.check(x.service.Respond(x.ctx, "b", token, true), pkg.ErrConflict)
	if items := x.index("b"); len(items) != 1 || items[0].InvitationID != token {
		t.Fatal("lost invitation on conflict")
	}
	x.check(x.service.Remove(x.ctx, "a", x.version("a"), "c"), nil)
	start := make(chan struct{})
	results := make(chan error, 2)
	for range 2 {
		go func() { <-start; results <- x.service.Respond(x.ctx, "b", token, true) }()
	}
	close(start)
	a, b := <-results, <-results
	if a != nil {
		a, b = b, a
	}
	x.check(a, nil)
	x.check(b, pkg.ErrNotFound)
	if len(x.roster("b").Members) != models.GroupDMMaxMembers {
		t.Fatal("lost last seat")
	}
}

func TestGroupDMIndexPagesDoNotMixUpMembershipAndReturn(t *testing.T) {
	x := newGroupFixture(t)
	for i := range 51 {
		req := groupRequest()
		req.ClientNonce = fmt.Sprintf("group-%03d", i)
		g, _, err := x.service.Create(x.ctx, "a", req)
		x.check(err, nil)
		x.groupID = g.ID
	}
	x.check(x.service.Leave(x.ctx, "b", x.version("b")), nil)
	ids, err := x.service.Add(x.ctx, "a", x.version("a"), []string{"d", "b"})
	x.check(err, nil)
	if !slices.Equal(ids, []string{"b"}) {
		t.Fatalf("invitations: %v", ids)
	}
	first, err := x.service.List(x.ctx, "b", "")
	x.check(err, nil)
	if len(first.Items) != 50 || first.Next != first.Items[49].ID {
		t.Fatal("bad first page")
	}
	last, err := x.service.List(x.ctx, "b", first.Next)
	x.check(err, nil)
	if len(last.Items) != 1 || last.Items[0].ID <= first.Next || last.Next != "" {
		t.Fatal("bad final page")
	}
	for _, item := range append(first.Items, last.Items...) {
		if (item.ID == x.groupID) != (item.InvitationID != "") || (item.InvitationID == "") != (item.MembershipID != "") {
			t.Fatalf("bad index entry: %+v", item)
		}
	}
}
