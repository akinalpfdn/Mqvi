package services_test

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/ws"
)

// noVoice is a platform with nobody in voice.
type noVoice struct {
	services.AccountVoiceDisconnector
}

func (noVoice) DisconnectUser(string, string) {}

type groupGate map[string]func(context.Context) (bool, error)

func (p groupGate) NotifyGroup(user, _, _ string, gate func(context.Context) (bool, error)) {
	p[user] = gate
}
func (x *groupFixture) actor(user string) services.GroupActor {
	return services.GroupActor{Group: x.groupID, User: user, Membership: x.version(user).MembershipID}
}
func (x *groupFixture) post(chat *services.GroupChat, user, nonce, body, reply string) *models.GroupMessage {
	x.t.Helper()
	msg, created, err := chat.Send(x.ctx, user, x.groupID, models.SendGroupMessage{MembershipID: x.actor(user).Membership, ClientNonce: nonce, Content: body, ReplyTo: reply}, nil)
	if err != nil || !created {
		x.t.Fatalf("post: %v created=%t", err, created)
	}
	return msg
}

// The list shows the last message on one line and holds no roster: the names of those it mentions come with it.
func TestGroupDMIndexNamesThoseTheLastMessageMentions(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	x.exec(`UPDATE users SET display_name='Deniz' WHERE id='b'`)
	chat := services.NewGroupChat(x.DB, &testutil.MockBroadcaster{}, groupGate{}, nil, 0, nil)
	if x.post(chat, "a", "nonce-0001", "hello all", ""); len(x.index("c")[0].LastMessage.Mentions) != 0 {
		t.Fatal("named someone the message does not mention")
	}

	// d is in no group: its name stays unknown here, as in the open chat.
	x.post(chat, "a", "nonce-0002", "<@b> and <@d> look", "")

	named := x.index("c")[0].LastMessage.Mentions
	if len(named) != 1 || named[0].ID != "b" || named[0].DisplayName == nil || *named[0].DisplayName != "Deniz" || named[0].Username == "" {
		t.Fatalf("mentions %+v", named)
	}
}

// An account in its restore period is still a member. The list marks it as deleted, as the open chat does, without its name.
func TestGroupDMIndexMarksAMentionedDeletedAccount(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	x.exec(`UPDATE users SET display_name='Deniz' WHERE id='b'`)
	chat := services.NewGroupChat(x.DB, &testutil.MockBroadcaster{}, groupGate{}, nil, 0, nil)
	x.post(chat, "a", "nonce-0001", "<@b> look", "")
	x.exec(`UPDATE users SET deleted_at=CURRENT_TIMESTAMP WHERE id='b'`)

	named := x.index("c")[0].LastMessage.Mentions

	if len(named) != 1 || named[0].ID != "b" || named[0].DeletedAt == nil || named[0].Username != "" || named[0].DisplayName != nil {
		t.Fatalf("mentions %+v", named)
	}
}

func TestGroupDMHistoryReceiptsAndRejoin(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	ctx, g := x.ctx, x.groupID
	gate := groupGate{}
	chat := services.NewGroupChat(x.DB, &testutil.MockBroadcaster{}, gate, nil, 0, nil)
	a, b := x.actor("a"), x.actor("b")
	x.exec(`UPDATE users SET read_receipts = 0`) // the 1:1 setting: groups show reads whatever it says
	m := x.post(chat, "a", "nonce-0001", "merhaba ekip", "")
	roster, err := x.service.Get(ctx, "b", g)
	x.check(err, nil)
	member, ok := roster.Member("a")
	if !ok || member.Username == "" || m.Author.Username != member.Username || x.index("b")[0].CreatedAt == nil {
		t.Fatal("missing member, author or group creation time")
	}
	if m.Seq != 1 || len(gate) != 2 || gate["a"] != nil {
		t.Fatal("unexpected initial messages or push audience")
	}
	checkGate := func(ok bool) {
		t.Helper()
		got, err := gate["b"](ctx)
		if err != nil || got != ok {
			t.Fatalf("eligible=%v want %v, %v", got, ok, err)
		}
	}
	checkGate(true)
	x.check(chat.Mute(ctx, b, true), nil)
	checkGate(false)
	x.check(chat.Mute(ctx, b, false), nil)
	checkGate(true)
	if i := x.index("b")[0]; i.Unread != 1 || i.LastMessage == nil || i.LastMessage.Content != "merhaba ekip" {
		t.Fatalf("preview %+v", i)
	}
	x.check(chat.Acknowledge(ctx, b, m.ID, false), nil)
	checkGate(true)
	x.check(chat.Acknowledge(ctx, b, m.ID, true), nil)
	seen, err := chat.History(ctx, "a", g, models.GroupPageQuery{})
	x.check(err, nil)
	if !slices.ContainsFunc(seen.Receipts, func(r models.GroupReceipt) bool { return r.UserID == "b" && r.Read == m.Seq }) {
		t.Fatalf("receipts %+v, want b at %d", seen.Receipts, m.Seq)
	}
	checkGate(false)
	x.check(chat.Pin(ctx, b, m.ID, true), pkg.ErrForbidden)
	x.check(chat.Pin(ctx, a, m.ID, true), nil)
	x.check(chat.React(ctx, b, m.ID, "👍", true), nil)
	x.check(chat.Edit(ctx, b, m.ID, "other"), pkg.ErrForbidden)
	x.check(chat.Delete(ctx, b, m.ID), pkg.ErrForbidden)
	x.check(chat.Edit(ctx, a, m.ID, "updated text"), nil)
	oldHits, err := chat.History(ctx, "c", g, models.GroupPageQuery{Search: "merhaba"})
	x.check(err, nil)
	if len(oldHits.Messages) != 0 {
		t.Fatal("previous text still searchable")
	}
	reply := x.post(chat, "b", "nonce-0001", "reply", m.ID)
	if reply.Reply == nil || reply.Reply.Author.Username != member.Username || reply.Reply.Content != "updated text" {
		t.Fatalf("quote %+v", reply)
	}
	page, err := chat.History(ctx, "c", g, models.GroupPageQuery{Pinned: true, Search: "updated"})
	x.check(err, nil)
	if len(page.Messages) != 1 || len(page.Messages[0].Reactions) != 1 || page.Receipts[1].Read != 1 || page.Receipts[1].Delivered != 1 {
		t.Fatalf("page %+v", page)
	}
	x.post(chat, "a", "queued-0001", "notification pending", "")
	checkGate(true)
	x.check(x.service.Leave(ctx, "b", x.version("b")), nil)
	checkGate(false)
	inv := x.invite("a", "b")
	old := x.post(chat, "a", "nonce-0002", "while away", "")
	if i := x.index("b")[0]; i.LastMessage != nil || i.Unread != 0 {
		t.Fatal("invitation disclosed messages")
	}
	for _, user := range []string{"b", "e"} {
		_, err := chat.History(ctx, user, g, models.GroupPageQuery{Search: "updated"})
		x.check(err, pkg.ErrNotFound)
	}
	x.check(chat.React(ctx, b, m.ID, "👍", true), pkg.ErrNotFound)
	x.check(x.service.Respond(ctx, "b", inv, true), nil)
	x.check(chat.Acknowledge(ctx, b, m.ID, true), pkg.ErrConflict)
	checkGate(false)
	fresh := x.actor("b")
	x.check(chat.Acknowledge(ctx, fresh, old.ID, true), nil)
	if i := x.index("b")[0]; i.Unread != 0 || i.LastMessage.Kind != "joined" {
		t.Fatalf("rejoin index %+v", i)
	}
	page, err = chat.History(ctx, "b", g, models.GroupPageQuery{})
	x.check(err, nil)
	mark := page.Receipts[2]
	if len(page.Messages) != 6 || page.Messages[3].Kind != "left" || mark.StartSeq != old.Seq || mark.Read != 0 || mark.Delivered != 0 || len(page.Messages[0].Reactions) != 0 {
		t.Fatalf("rejoin page %+v", page)
	}
	x.check(chat.Delete(ctx, a, m.ID), nil)
	page, err = chat.History(ctx, "b", g, models.GroupPageQuery{})
	x.check(err, nil)
	if page.Messages[0].Reply == nil || !page.Messages[0].Reply.Deleted || page.Messages[0].Reply.Content != "" {
		t.Fatal("deleted quote retained content")
	}
	page, err = chat.History(ctx, "b", g, models.GroupPageQuery{Search: "updated"})
	x.check(err, nil)
	if len(page.Messages) != 0 {
		t.Fatal("deleted message still searchable")
	}
	_, _, err = chat.Send(ctx, "a", g, models.SendGroupMessage{MembershipID: a.Membership, ClientNonce: "nonce-0001", Content: "retry"}, nil)
	x.check(err, pkg.ErrConflict)
}

func TestGroupDMReceiptRefreshHint(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	var events []ws.Event
	hub := &testutil.MockBroadcaster{BroadcastToUsersFn: func(ids []string, event ws.Event) {
		if event.Op != ws.OpGroupDMChanged || event.Data != x.groupID {
			t.Fatal("group invalidation changed its audience or payload")
		}
		if event.ThreadOnly && !event.ReceiptsOnly {
			t.Fatal("only receipt hints can skip the index")
		}
		switch len(events) {
		case 2:
			if !slices.Equal(ids, []string{"b"}) || event.ThreadOnly {
				t.Fatalf("wrong reader audience %v", ids)
			}
		case 3:
			if len(ids) != 2 || !event.ThreadOnly || slices.Contains(ids, "b") {
				t.Fatalf("wrong peer audience %v", ids)
			}
		default:
			if len(ids) != 3 {
				t.Fatalf("wrong audience %v", ids)
			}
		}
		events = append(events, event)
	}}
	chat := services.NewGroupChat(x.DB, hub, nil, nil, 0, nil)
	msg := x.post(chat, "a", "receipt-001", "hello", "")
	for _, read := range []bool{false, true, true} {
		x.check(chat.Acknowledge(x.ctx, x.actor("b"), msg.ID, read), nil)
	}
	x.check(chat.Edit(x.ctx, x.actor("a"), msg.ID, "updated"), nil)
	if len(events) != 5 || events[0].ReceiptsOnly || !events[1].ThreadOnly || !events[2].ReceiptsOnly || !events[3].ReceiptsOnly || events[4].ReceiptsOnly {
		t.Fatal("only changes to delivery and read markers may carry the receipts hint")
	}
	if !events[0].AppendOnly || events[1].AppendOnly || events[2].AppendOnly || events[3].AppendOnly || events[4].AppendOnly {
		t.Fatal("only new messages may carry the append hint")
	}
	page, err := chat.History(x.ctx, "a", x.groupID, models.GroupPageQuery{After: msg.Seq})
	x.check(err, nil)
	if page.Messages == nil || len(page.Messages) != 0 || page.More || page.Receipts[1].Read != msg.Seq {
		t.Fatal("an empty catch-up page must still carry the latest receipts")
	}
}

func TestGroupDMConcurrencyPaginationAndIsolation(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	ctx, g := x.ctx, x.groupID
	var mu sync.Mutex
	events := 0
	hub := &testutil.MockBroadcaster{BroadcastToUsersFn: func(ids []string, event ws.Event) { mu.Lock(); defer mu.Unlock(); events++ }}
	chat := services.NewGroupChat(x.DB, hub, nil, nil, 0, nil)
	a := x.actor("a")
	req := models.SendGroupMessage{MembershipID: a.Membership, ClientNonce: "dup-0001", Content: "hello"}
	results := make(chan error, 4)
	for range 4 {
		go func() { _, _, err := chat.Send(ctx, "a", g, req, nil); results <- err }()
	}
	for range 4 {
		x.check(<-results, nil)
	}
	first, created, err := chat.Send(ctx, "a", g, req, nil)
	x.check(err, nil)
	if created || first.Seq != 1 || events != 1 {
		t.Fatalf("duplicate applied %d", events)
	}
	for i := 2; i <= 52; i++ {
		x.post(chat, "a", fmt.Sprintf("nonce-%03d", i), "hello", "")
	}
	p, err := chat.History(ctx, "a", g, models.GroupPageQuery{})
	x.check(err, nil)
	if len(p.Messages) != 50 || !p.More || p.Messages[0].Seq != 3 || p.Messages[49].Seq != 52 {
		t.Fatal("bad first page")
	}
	p, err = chat.History(ctx, "a", g, models.GroupPageQuery{Before: 3})
	x.check(err, nil)
	if len(p.Messages) != 2 || p.More {
		t.Fatal("bad older page")
	}
	p, err = chat.History(ctx, "a", g, models.GroupPageQuery{After: 1})
	x.check(err, nil)
	if !p.More || p.Messages[0].Seq != 2 || p.Messages[49].Seq != 51 {
		t.Fatal("bad catchup page")
	}
	next := groupRequest()
	next.ClientNonce = "another-01"
	other, _, err := x.service.Create(ctx, "a", next)
	x.check(err, nil)
	m, _ := other.Member("a")
	req.MembershipID = m.ID
	req.ReplyTo = first.ID
	_, _, err = chat.Send(ctx, "a", other.ID, req, nil)
	if !errors.Is(err, pkg.ErrNotFound) || events != 52 {
		t.Fatalf("cross-group reply %v events=%d", err, events)
	}
	for _, u := range []string{"b", "c", "a"} {
		x.check(x.service.Leave(ctx, u, x.version(u)), nil)
	}
	var n int
	x.check(x.DB.QueryRow("SELECT count(*) FROM group_dm_fts WHERE group_dm_fts MATCH 'hello'").Scan(&n), nil)
	if n != 0 {
		t.Fatal("closed group retained search data")
	}
}

// silentNotifier drops the bulk-change hints: these tests are about the group's own events.
type silentNotifier struct{}

func (silentNotifier) ConversationsChanged(models.ChangedConversations) {}

func TestGroupDMPlatformBanRefreshesCurrentPeers(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	chat := services.NewGroupChat(x.DB, &testutil.MockBroadcaster{}, nil, nil, 0, nil)
	x.post(chat, "b", "nonce-0001", "remove me", "")
	x.post(chat, "b", "nonce-0002", "also remove", "")
	x.check(x.service.Leave(x.ctx, "b", x.version("b")), nil)
	var peers []string
	hub := &testutil.MockEventPublisher{}
	hub.BroadcastToUsersFn = func(users []string, event ws.Event) {
		if event.Op != ws.OpGroupDMSync {
			return
		}
		p, err := chat.History(x.ctx, "a", x.groupID, models.GroupPageQuery{})
		x.check(err, nil)
		if len(p.Messages) != 1 || p.Messages[0].Kind != "left" {
			t.Fatal("group refreshed before bulk deletion committed")
		}
		peers = append(peers, users...)
	}
	admin := services.NewAdminUserService(x.DB, repository.NewSQLiteUserRepo(x.DB), nil, nil, hub, noVoice{}, nil,
		services.NewFileCleanupService(x.DB, nil, nil, nil, nil), silentNotifier{})
	x.check(admin.PlatformBanUser(x.ctx, "e", "b", "", true), nil)
	slices.Sort(peers)
	if !slices.Equal(peers, []string{"a", "c"}) {
		t.Fatalf("wrong refresh audience: %v", peers)
	}
}

func TestGroupDMPlatformBanRollsBackFailedDeletion(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	hub := &testutil.MockEventPublisher{}
	chat := services.NewGroupChat(x.DB, hub, nil, nil, 0, nil)
	x.post(chat, "b", "nonce-0001", "original", "")
	_, err := x.DB.Exec(`CREATE TRIGGER reject_moderation BEFORE UPDATE OF deleted ON group_dm_messages
        BEGIN SELECT RAISE(ABORT,'failed deletion'); END`)
	x.check(err, nil)
	hub.BroadcastToUsersFn = func([]string, ws.Event) { t.Fatal("published rolled-back moderation") }
	users := repository.NewSQLiteUserRepo(x.DB)
	admin := services.NewAdminUserService(x.DB, users, nil, nil, hub, noVoice{}, nil,
		services.NewFileCleanupService(x.DB, nil, nil, nil, nil), silentNotifier{})
	if err := admin.PlatformBanUser(x.ctx, "e", "b", "", true); err == nil {
		t.Fatal("failed deletion must surface to the admin")
	}
	user, err := users.GetByID(x.ctx, "b")
	x.check(err, nil)
	if user.IsPlatformBanned {
		t.Fatal("a partial ban would prevent retrying the deletion")
	}
}

func TestGroupDMReportAndModeration(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	ctx := x.ctx
	chat := services.NewGroupChat(x.DB, &testutil.MockBroadcaster{}, nil, nil, 0, nil)
	m := x.post(chat, "a", "nonce-0001", "actual text", "")
	repo := repository.NewSQLiteReportRepo(x.DB)
	svc := services.NewReportService(repo, nil, repository.NewSQLiteUserRepo(x.DB), nil, nil, nil, nil, nil, nil, nil, nil, nil)
	req := &models.CreateReportRequest{GroupDMMessageID: m.ID, GroupMembershipID: x.actor("b").Membership, Reason: "spam", Description: "unwanted messages", MessageExcerpt: "forged"}
	_, err := svc.CreateReport(ctx, "e", "a", req)
	x.check(err, pkg.ErrNotFound)
	_, err = svc.CreateReport(ctx, "b", "c", req)
	x.check(err, pkg.ErrNotFound)
	report, err := svc.CreateReport(ctx, "b", "a", req)
	x.check(err, nil)
	_, err = svc.CreateReport(ctx, "b", "a", req)
	x.check(err, pkg.ErrAlreadyExists)
	pending, n, err := repo.ListPending(ctx, 10, 0)
	x.check(err, nil)
	if n != 1 || *pending[0].GroupDMMessageID != m.ID || *pending[0].MessageExcerpt != "actual text" {
		t.Fatalf("pending %+v", pending)
	}
	mod := services.NewReportModerationService(repo, nil, nil, nil, chat)
	x.check(mod.DeleteReportedMessage(ctx, report.ID, "c"), nil)
	p, err := chat.History(ctx, "a", x.groupID, models.GroupPageQuery{})
	x.check(err, nil)
	if len(p.Messages) != 0 {
		t.Fatal("moderated message remained")
	}
}
