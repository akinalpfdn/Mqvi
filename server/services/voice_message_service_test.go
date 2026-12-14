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
		msg, err := chat.Create(ctx, "u1", "vc", &models.CreateVoiceMessageRequest{SessionStart: rooms["vc"], Content: text, ReplyToID: parent})
		if err != nil {
			t.Fatal(err)
		}
		return msg
	}
	parent := create("original", nil)
	reply, err := chat.Create(ctx, "u1", "vc", &models.CreateVoiceMessageRequest{SessionStart: 11, Content: "reply", ReplyToID: &parent.ID, Attachments: []models.VoiceMessageAttachment{{Filename: "a.jpg", FileURL: "/a.jpg", FileSize: 123}}})
	if err != nil || len(reply.Attachments) != 1 {
		t.Fatal(err)
	}
	events = nil
	if ref := reply.ReferencedMessage; ref == nil || ref.Author.ID != "u1" || *ref.Content != "original" {
		t.Fatalf("missing reply: %+v", ref)
	}
	if _, err := chat.Create(ctx, "u1", "other", &models.CreateVoiceMessageRequest{SessionStart: 22, Content: "leak", ReplyToID: &parent.ID}); !errors.Is(err, pkg.ErrNotFound) {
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
	// The old cleanup may run after a new call has started in the very same channel.
	rooms["vc"] = 33
	fresh := create("new session", nil)
	if _, err := chat.SetReaction(ctx, "u1", "vc", reply.ID, "🔥", true); !errors.Is(err, pkg.ErrNotFound) {
		t.Fatalf("previous session: %v", err)
	}
	count := len(events)
	if _, err := chat.Create(ctx, "u1", "vc", &models.CreateVoiceMessageRequest{SessionStart: 11, Content: "stale"}); !errors.Is(err, pkg.ErrConflict) {
		t.Fatal(err)
	}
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

func TestVoiceChatRollbackAndRetry(t *testing.T) {
	f := dbtest.New(t)
	f.User("u1")
	ctx := context.Background()
	files := &testutil.MockFileDeleter{DeleteFromURLCheckedFn: func(string) error { return errors.New("busy") }}
	repo := repository.NewSQLiteVoiceMessageRepo(f.DB)
	chat := NewVoiceMessageService(repo, chatSessions{"vc": 11}, &testutil.MockBroadcaster{}, &testutil.MockFileURLSigner{}, files, grants{}.resolver())
	create := func() error {
		_, err := chat.Create(ctx, "u1", "vc", &models.CreateVoiceMessageRequest{SessionStart: 11, HasFiles: true, Attachments: []models.VoiceMessageAttachment{{Filename: "a", FileURL: "/a"}, {Filename: "b", FileURL: "/b"}}})
		return err
	}
	exec := func(query string) {
		t.Helper()
		if _, err := f.DB.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	count := func(query string, want int) {
		t.Helper()
		var n int
		if err := f.DB.QueryRow(query).Scan(&n); err != nil || n != want {
			t.Fatalf("%s: %d, %v", query, n, err)
		}
	}
	exec("CREATE TEMP TRIGGER reject_file BEFORE INSERT ON voice_message_attachments WHEN NEW.file_name = 'b' BEGIN SELECT RAISE(ABORT, 'failed'); END")
	if err := create(); err == nil {
		t.Fatal("expected failed attachment")
	}
	count("SELECT count(*) FROM voice_messages", 0)
	count("SELECT count(*) FROM voice_message_attachments", 0)
	exec("DROP TRIGGER reject_file")
	if err := create(); err != nil {
		t.Fatal(err)
	}
	exec("CREATE TEMP TRIGGER reject_queue BEFORE INSERT ON cleanup_failed_files BEGIN SELECT RAISE(ABORT, 'busy'); END")
	if _, err := repo.RemoveWithFiles(ctx, "vc", 11, ""); err == nil {
		t.Fatal("expected failed queue")
	}
	count("SELECT count(*) FROM voice_message_attachments", 2)
	exec("DROP TRIGGER reject_queue")
	chat.CleanupChannel(ctx, "vc", 11)
	count("SELECT count(*) FROM voice_messages", 0)
	count("SELECT count(*) FROM cleanup_failed_files WHERE file_url IN ('/a','/b')", 2)
}

func TestVoiceChatReactionsPublishInCommitOrder(t *testing.T) {
	f := dbtest.New(t)
	for _, user := range []string{"u1", "u2"} {
		f.User(user)
	}
	var counts []int
	hub := &testutil.MockBroadcaster{BroadcastToUsersFn: func(_ []string, e ws.Event) {
		if e.Op == ws.OpVoiceReactionUpdate {
			reactions := e.Data.(map[string]any)["reactions"].([]models.ReactionGroup)
			counts = append(counts, reactions[0].Count)
		}
	}}
	chat := NewVoiceMessageService(repository.NewSQLiteVoiceMessageRepo(f.DB), chatSessions{"vc": 11}, hub, &testutil.MockFileURLSigner{}, &testutil.MockFileDeleter{}, grants{}.resolver())
	msg, err := chat.Create(t.Context(), "u1", "vc", &models.CreateVoiceMessageRequest{SessionStart: 11, Content: "hello"})
	if err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	for _, user := range []string{"u1", "u2"} {
		go func() { _, err := chat.SetReaction(t.Context(), user, "vc", msg.ID, "ok", true); results <- err }()
	}
	for range 2 {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	if !slices.Equal(counts, []int{1, 2}) {
		t.Fatalf("published counts: %v", counts)
	}
}

func TestVoiceChatRecoveryBoundary(t *testing.T) {
	ctx := context.Background()
	f := dbtest.New(t)
	f.User("u1")
	repo := repository.NewSQLiteVoiceMessageRepo(f.DB)
	for _, start := range []int64{10, 20} {
		name := "current"
		if start == 10 {
			name = "old"
		}
		_, err := repo.CreateComplete(ctx, &models.VoiceMessage{
			ChannelID: "vc", UserID: "u1", SessionStart: start,
			Attachments: []models.VoiceMessageAttachment{{Filename: name, FileURL: "/" + name, FileSize: 1}},
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 2; i++ {
		if err := repo.RecoverBefore(ctx, 20); err != nil {
			t.Fatal(err)
		}
	}
	var current, queued int
	if err := f.DB.QueryRow("SELECT count(*) FROM voice_messages WHERE session_start=20").Scan(&current); err != nil {
		t.Fatal(err)
	}
	if err := f.DB.QueryRow("SELECT count(*) FROM cleanup_failed_files WHERE file_url='/old'").Scan(&queued); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := f.DB.QueryRow("SELECT count(*) FROM voice_messages WHERE session_start<20").Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != 0 || current != 1 || queued != 1 {
		t.Fatalf("old=%d current=%d queued=%d", left, current, queued)
	}
}
