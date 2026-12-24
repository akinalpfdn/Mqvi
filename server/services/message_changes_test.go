package services

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

func changesService(perms models.Permission, repo *testutil.MockMessageRepo) MessageService {
	return newTestMessageService(
		repo, &testutil.MockAttachmentRepo{}, &testutil.MockChannelRepo{}, &testutil.MockUserRepo{},
		&testutil.MockMentionRepo{}, &testutil.MockRoleMentionRepo{}, &testutil.MockRoleRepo{}, &testutil.MockReactionRepo{},
		&testutil.MockBroadcastAndOnline{},
		&testutil.MockChannelPermResolver{
			ResolveChannelPermissionsFn: func(context.Context, string, string) (models.Permission, error) { return perms, nil },
		},
	)
}

// The feed is for the live events' audience: both permissions, never one of them. Anyone else learns nothing, not even
// that something changed.
func TestChannelChanges_AreOnlyForThoseWhoGetTheLiveEvents(t *testing.T) {
	asked := 0
	repo := &testutil.MockMessageRepo{
		ChangesFn: func(_ context.Context, _ string, after int64, _ int, _ bool) (*models.MessageChanges, error) {
			asked++
			return &models.MessageChanges{Edited: []models.Message{}, Deleted: []string{"m1"}, Seq: after + 1, Complete: true}, nil
		},
	}
	tests := []struct {
		name    string
		perms   models.Permission
		allowed bool
	}{
		{"should answer someone who may view and read", models.PermViewChannel | models.PermReadMessages, true},
		{"should refuse someone who may only view", models.PermViewChannel, false},
		{"should refuse someone who may only read", models.PermReadMessages, false},
		{"should refuse someone without any permission", 0, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			asked = 0

			changes, err := changesService(tt.perms, repo).GetChanges(context.Background(), "c1", "u1", 3, 0, true)

			if tt.allowed {
				if err != nil || changes.Seq != 4 || len(changes.Deleted) != 1 {
					t.Fatalf("reader got %+v, %v", changes, err)
				}
				return
			}
			if !errors.Is(err, pkg.ErrForbidden) || changes != nil || asked != 0 {
				t.Fatalf("got %+v, %v after %d reads of the log; want forbidden before any read", changes, err, asked)
			}
		})
	}
}

func TestChannelChanges_AnswerAtMostTwoHundredRows(t *testing.T) {
	var asked []int
	repo := &testutil.MockMessageRepo{
		ChangesFn: func(_ context.Context, _ string, _ int64, limit int, _ bool) (*models.MessageChanges, error) {
			asked = append(asked, limit)
			return &models.MessageChanges{Edited: []models.Message{}, Deleted: []string{}, Complete: true}, nil
		},
	}
	service := changesService(models.PermViewChannel|models.PermReadMessages, repo)

	for _, limit := range []int{0, 500, 50} {
		if _, err := service.GetChanges(context.Background(), "c1", "u1", 0, limit, false); err != nil {
			t.Fatal(err)
		}
	}

	if fmt.Sprint(asked) != "[200 200 50]" {
		t.Fatalf("the log was asked for %v rows, want [200 200 50]", asked)
	}
}

func TestDMChanges_AreForMembersOnlyAndAnswerAtMostTwoHundredRows(t *testing.T) {
	service, repo, _ := deliveryService(false)

	_, outsider := service.GetMessageChanges(context.Background(), "eve", "c1", 0, 0, true)
	askedForOutsider := repo.changesLimit
	_, err := service.GetMessageChanges(context.Background(), "alice", "c1", 0, 500, false)

	if !errors.Is(outsider, pkg.ErrForbidden) || askedForOutsider != 0 {
		t.Fatalf("a non-member got %v (log asked for %d rows), want forbidden before any read", outsider, askedForOutsider)
	}
	if err != nil || repo.changesLimit != 200 {
		t.Fatalf("member: %v, the log was asked for %d rows, want 200", err, repo.changesLimit)
	}
}

// A page's position is read before the page: a change landing between the two is asked for again, never skipped.
func TestPages_CarryAPositionReadBeforeThePage(t *testing.T) {
	head := int64(7)
	channelRepo := &testutil.MockMessageRepo{
		ChangeLogHeadFn: func(context.Context) (int64, error) { return head, nil },
		GetByChannelIDFn: func(context.Context, string, string, int) ([]models.Message, error) {
			head = 8 // a change lands while the page is read
			return []models.Message{{ID: "m1"}}, nil
		},
	}
	page, err := changesService(models.PermViewChannel|models.PermReadMessages, channelRepo).GetByChannelID(context.Background(), "c1", "u1", "", 50)
	if err != nil || page.ChangesSeq != 7 {
		t.Fatalf("channel page at %+v (%v), want 7", page, err)
	}

	service, dmRepo, _ := deliveryService(false)
	dmRepo.head = 9
	dmPage, err := service.GetMessages(context.Background(), "alice", "c1", "", 50)
	if err != nil || dmPage.ChangesSeq != 9 {
		t.Fatalf("dm page at %+v (%v), want 9", dmPage, err)
	}
}

// The feed tells a reader the same as a page would: author, files, reactions and the sender's own ticks included.
func TestChanges_CarryMessagesAsAPageDoes(t *testing.T) {
	f := newAnnounceFixture(t, func() {})
	ctx := context.Background()
	sent, _, err := f.messages.Create(ctx, f.channel, "alice", &models.CreateMessageRequest{Content: "hi <@bob>"},
		func(context.Context, string) ([]models.Attachment, error) {
			return []models.Attachment{{Filename: "a.txt", FileURL: "/a"}}, nil
		})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.reactions.ToggleReaction(ctx, sent.ID, "bob", "👍"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := f.dms.SendMessage(ctx, "alice", f.dm, &models.CreateDMMessageRequest{Content: "hi"}, nil); err != nil {
		t.Fatal(err)
	}

	page, err := f.messages.GetByChannelID(ctx, f.channel, "bob", "", 50)
	if err != nil {
		t.Fatal(err)
	}
	changes, err := f.messages.GetChanges(ctx, f.channel, "bob", 0, 0, true)
	if err != nil {
		t.Fatal(err)
	}
	dmChanges, err := f.dms.GetMessageChanges(ctx, "alice", f.dm, 0, 0, true)
	if err != nil {
		t.Fatal(err)
	}

	if len(*changes.Created) != 1 || len(changes.Edited) != 0 || changes.Seq != page.ChangesSeq {
		t.Fatalf("created %d, edited %d, at %d (page at %d)", len(*changes.Created), len(changes.Edited), changes.Seq, page.ChangesSeq)
	}
	fromFeed, fromPage := asJSON(t, (*changes.Created)[0]), asJSON(t, page.Messages[0])
	if fromFeed != fromPage {
		t.Fatalf("the feed and the page tell the message differently:\n feed %s\n page %s", fromFeed, fromPage)
	}
	if created := *dmChanges.Created; len(created) != 1 || created[0].Delivered == nil || *created[0].Delivered {
		t.Fatalf("own DM from the feed: %+v, want it with an undelivered tick", created)
	}
}

// Asking for what is older than a message that is gone is not the start of the conversation.
func TestPages_SayWhenTheMessageTheyStartFromIsGone(t *testing.T) {
	f := newAnnounceFixture(t, func() {})
	ctx := context.Background()
	first, second := f.channelMessage(), f.channelMessage()
	dmFirst, dmSecond := f.dmMessage(), f.dmMessage()
	other := f.Message(dbtest.MessageSeed{ChannelID: f.Channel("", f.server), UserID: "alice", Content: ptr("x")})
	otherDM := f.DMMessage(dbtest.DMMessageSeed{Content: ptr("x")})
	if err := f.messages.Delete(ctx, f.server, second, "alice", 0); err != nil {
		t.Fatal(err)
	}
	if err := f.dms.DeleteMessage(ctx, "alice", dmSecond); err != nil {
		t.Fatal(err)
	}
	read := map[string]func(before string) (messages int, missing bool, err error){
		"channel": func(before string) (int, bool, error) {
			page, err := f.messages.GetByChannelID(ctx, f.channel, "alice", before, 50)
			if err != nil {
				return 0, false, err
			}
			return len(page.Messages), page.CursorMissing, nil
		},
		"dm": func(before string) (int, bool, error) {
			page, err := f.dms.GetMessages(ctx, "alice", f.dm, before, 50)
			if err != nil {
				return 0, false, err
			}
			return len(page.Messages), page.CursorMissing, nil
		},
	}
	for _, tt := range []struct {
		name, kind, before string
		messages           int
		missing            bool
	}{
		{"channel page before a deleted message", "channel", second, 0, true},
		{"channel page before the first message", "channel", first, 0, false},
		{"channel page before another channel's message", "channel", other, 0, true},
		{"newest channel page", "channel", "", 1, false},
		{"dm page before a deleted message", "dm", dmSecond, 0, true},
		{"dm page before the first message", "dm", dmFirst, 0, false},
		{"dm page before another conversation's message", "dm", otherDM, 0, true},
		{"newest dm page", "dm", "", 1, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			messages, missing, err := read[tt.kind](tt.before)
			if err != nil || messages != tt.messages || missing != tt.missing {
				t.Fatalf("%d messages, cursor missing %v (%v); want %d, %v", messages, missing, err, tt.messages, tt.missing)
			}
		})
	}
}
