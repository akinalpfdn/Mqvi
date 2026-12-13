package services

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
	"github.com/akinalp/mqvi/ws"
)

type chatSessions map[string]int64

func (sessions chatSessions) VoiceChatSession(channelID string) (int64, []string) {
	return sessions[channelID], []string{"u1", "u2", "mod"}
}

func TestVoiceChatSession(t *testing.T) {
	ctx := context.Background()
	f := dbtest.New(t)
	for _, id := range []string{"u1", "u2", "mod", "outsider"} {
		f.User(id)
	}
	repo := repository.NewSQLiteVoiceMessageRepo(f.DB)
	rooms := chatSessions{"vc": 11, "other": 22}
	var events []string
	var removed []string
	hub := &testutil.MockBroadcaster{BroadcastToUsersFn: func(ids []string, event ws.Event) {
		if !slices.Equal(ids, []string{"u1", "u2", "mod"}) {
			t.Fatalf("wrong audience: %v", ids)
		}
		events = append(events, event.Op)
	}}
	files := &testutil.MockFileDeleter{DeleteFromURLFn: func(url string) { removed = append(removed, url) }}
	chat := NewVoiceMessageService(repo, rooms, hub, &testutil.MockFileURLSigner{}, files, grants{"mod:vc": models.PermManageMessages}.resolver())
	create := func(text string, parent *string) *models.VoiceMessage {
		msg, err := chat.Create(ctx, "u1", "vc", &models.CreateVoiceMessageRequest{Content: text, ReplyToID: parent})
		if err != nil {
			t.Fatal(err)
		}
		return msg
	}
	parent := create("original", nil)
	reply := create("reply", &parent.ID)
	if ref := reply.ReferencedMessage; ref == nil || ref.Author.ID != "u1" || *ref.Content != "original" {
		t.Fatalf("missing reply: %+v", ref)
	}
	if _, err := chat.Create(ctx, "u1", "other", &models.CreateVoiceMessageRequest{Content: "leak", ReplyToID: &parent.ID}); !errors.Is(err, pkg.ErrNotFound) {
		t.Fatalf("cross-room reply: %v", err)
	}
	if _, err := chat.SetReaction(ctx, "outsider", "vc", reply.ID, "🔥", true); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("outsider: %v", err)
	}
	if _, err := chat.SetReaction(ctx, "u1", "other", reply.ID, "🔥", true); !errors.Is(err, pkg.ErrNotFound) {
		t.Fatalf("other room: %v", err)
	}
	for _, id := range []string{"u1", "u2", "u2"} {
		if _, err := chat.SetReaction(ctx, id, "vc", reply.ID, "🔥", true); err != nil {
			t.Fatal(err)
		}
	}
	if len(events) != 3 || events[0] != ws.OpVoiceReactionUpdate {
		t.Fatal(events)
	}
	if _, err := chat.Update(ctx, "u1", "vc", parent.ID, &models.UpdateVoiceMessageRequest{Content: "edited"}); err != nil {
		t.Fatal(err)
	}
	latest, err := chat.List(ctx, "u1", "vc", 0, 1)
	if err != nil || len(latest) != 1 || latest[0].ID != reply.ID || *latest[0].ReferencedMessage.Content != "edited" || len(latest[0].Reactions) != 1 || latest[0].Reactions[0].Count != 2 {
		t.Fatalf("page: %+v, %v", latest, err)
	}
	older, err := chat.List(ctx, "u1", "vc", latest[0].Sequence, 1)
	if err != nil || len(older) != 1 || older[0].ID != parent.ID {
		t.Fatalf("older: %+v, %v", older, err)
	}
	groups, err := chat.SetReaction(ctx, "u2", "vc", reply.ID, "🔥", false)
	if err != nil || len(groups) != 1 || groups[0].Count != 1 {
		t.Fatalf("removal: %+v, %v", groups, err)
	}
	if err := chat.Delete(ctx, "u2", "vc", parent.ID); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("unauthorized delete: %v", err)
	}
	if err := chat.Delete(ctx, "mod", "vc", parent.ID); err != nil {
		t.Fatal(err)
	}
	if msg, err := repo.GetByID(ctx, reply.ID); err != nil || msg.ReferencedMessage != nil || msg.ReplyToID == nil {
		t.Fatalf("deleted reference: %+v %v", msg, err)
	}
	if _, err := chat.AttachFile(ctx, reply.ID, "a.jpg", "/a.jpg", 123, nil); err != nil {
		t.Fatal(err)
	}
	// The old cleanup may run after a new call has started in the very same channel.
	rooms["vc"] = 33
	fresh := create("new session", nil)
	if _, err := chat.SetReaction(ctx, "u1", "vc", reply.ID, "🔥", true); !errors.Is(err, pkg.ErrNotFound) {
		t.Fatalf("previous session: %v", err)
	}
	count := len(events)
	chat.BroadcastCreate(ctx, reply)
	if len(events) != count {
		t.Fatal("late upload reached the new room")
	}
	chat.CleanupChannel(ctx, "vc", 11)
	if !slices.Equal(removed, []string{"/a.jpg"}) {
		t.Fatal(removed)
	}
	if _, err := repo.GetByID(ctx, reply.ID); !errors.Is(err, pkg.ErrNotFound) {
		t.Fatal("old reply survived")
	}
	if groups, err := repo.Reactions(ctx, []string{reply.ID}); err != nil || len(groups) != 0 {
		t.Fatalf("reactions survived: %v %v", groups, err)
	}
	if msgs, err := chat.List(ctx, "u1", "vc", 0, 10); err != nil || len(msgs) != 1 || msgs[0].ID != fresh.ID {
		t.Fatalf("new session: %v %v", msgs, err)
	}
}
