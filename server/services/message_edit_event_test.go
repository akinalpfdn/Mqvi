package services

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil/dbtest"
	"github.com/akinalp/mqvi/ws"
)

// A client replaces its row with the message an edit event carries and moves its position past the change, so the
// change log never repairs what the event left out: every reaction vanished from the screen (2026-12-23).

// asClientRow is v as the client holds it: decoded, without what only an event or only a page carries.
func asClientRow(t *testing.T, v any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var row map[string]any
	if err := json.Unmarshal(raw, &row); err != nil {
		t.Fatal(err)
	}
	delete(row, "change_seq")
	delete(row, "prev_seq")
	return row
}

func assertSameRow(t *testing.T, event, page map[string]any) {
	t.Helper()
	for field := range page {
		if !reflect.DeepEqual(event[field], page[field]) {
			t.Errorf("%s: the edit event says %v, a page says %v", field, event[field], page[field])
		}
	}
	for field := range event {
		if _, ok := page[field]; !ok {
			t.Errorf("%s: only the edit event has it: %v", field, event[field])
		}
	}
}

func TestEditEvent_ShouldCarryTheMessageAsAPageShowsIt(t *testing.T) {
	ctx := context.Background()

	t.Run("channel", func(t *testing.T) {
		f := newAnnounceFixture(t, func() {})
		answered := f.channelMessage()
		sent, _, err := f.messages.Create(ctx, f.channel, "alice", &models.CreateMessageRequest{Content: "teh <@bob>", ReplyToID: &answered, ClientNonce: "nonce-0001"}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := repository.NewSQLiteAttachmentRepo(f.DB).Create(ctx, &models.Attachment{MessageID: sent.ID, Filename: "a.png", FileURL: "/a.png"}); err != nil {
			t.Fatal(err)
		}
		for _, user := range []string{"alice", "bob"} {
			if err := f.reactions.ToggleReaction(ctx, sent.ID, user, "👍"); err != nil {
				t.Fatal(err)
			}
		}

		if _, err := f.messages.Update(ctx, f.server, sent.ID, "alice", &models.UpdateMessageRequest{Content: "the <@bob>"}); err != nil {
			t.Fatal(err)
		}

		page, err := f.messages.GetByChannelID(ctx, f.channel, "bob", "", 1)
		if err != nil || len(page.Messages) != 1 {
			t.Fatalf("page %+v, %v", page, err)
		}
		row := asClientRow(t, page.Messages[0])
		if len(row["reactions"].([]any)) != 1 || len(row["attachments"].([]any)) != 1 || len(row["mentions"].([]any)) != 1 {
			t.Fatalf("the page lacks what the message was given: %v", row)
		}
		assertSameRow(t, asClientRow(t, f.hub.eventsFor("bob", ws.OpMessageUpdate)[0].Data), row)
	})

	t.Run("dm", func(t *testing.T) {
		f := newAnnounceFixture(t, func() {})
		answered := f.dmMessage()
		sent, _, err := f.dms.SendMessage(ctx, "alice", f.dm, &models.CreateDMMessageRequest{Content: "teh", ReplyToID: &answered, ClientNonce: "nonce-0001"}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := f.dms.ToggleReaction(ctx, "bob", sent.ID, "👍"); err != nil {
			t.Fatal(err)
		}

		if _, err := f.dms.EditMessage(ctx, "alice", sent.ID, &models.UpdateDMMessageRequest{Content: "the"}); err != nil {
			t.Fatal(err)
		}

		page, err := f.dms.GetMessages(ctx, "bob", f.dm, "", 1)
		if err != nil || len(page.Messages) != 1 {
			t.Fatalf("page %+v, %v", page, err)
		}
		assertSameRow(t, asClientRow(t, f.hub.eventsFor("bob", ws.OpDMMessageUpdate)[0].Data), asClientRow(t, page.Messages[0]))
	})
}

// reactedBeforeUpdate has a reaction land between the edit's first read of the message and its write.
type reactedBeforeUpdate struct {
	repository.MessageRepository
	react func()
}

func (r reactedBeforeUpdate) Update(ctx context.Context, m *models.Message) error {
	r.react()
	return r.MessageRepository.Update(ctx, m)
}

func TestEditEvent_ShouldKeepAReactionAddedWhileTheEditWasBeingMade(t *testing.T) {
	ctx := context.Background()
	f := newAnnounceFixture(t, func() {})
	id := f.Message(dbtest.MessageSeed{ChannelID: f.channel, UserID: "alice", Content: ptr("old")})
	f.messages.messageRepo = reactedBeforeUpdate{f.messages.messageRepo, func() {
		if err := f.reactions.ToggleReaction(ctx, id, "bob", "👍"); err != nil {
			t.Error(err)
		}
	}}

	edited, err := f.messages.Update(ctx, f.server, id, "alice", &models.UpdateMessageRequest{Content: "new"})

	if err != nil || len(edited.Reactions) != 1 || edited.Reactions[0].Count != 1 {
		t.Fatalf("edited %+v, %v: want bob's reaction on it", edited, err)
	}
}
