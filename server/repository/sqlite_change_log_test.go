package repository

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

// Every edit and delete of a channel or DM message is in its conversation's change log; a message deleted after an edit
// is only deleted, and an edited one comes back as it is now (design 009).
func TestChangeLog_RecordsEditsAndDeletesOfChannelsAndDMs(t *testing.T) {
	f := dbtest.New(t)
	ctx := context.Background()
	channel := f.Channel("", "")
	u1, u2 := f.User(""), f.User("")
	dm := f.DMChannel("", u1, u2)
	messages, dms := NewSQLiteMessageRepo(f.DB), NewSQLiteDMRepo(f.DB)
	m := map[string]string{}
	for _, name := range []string{"edited", "deleted", "both"} {
		m[name] = f.Message(dbtest.MessageSeed{ChannelID: channel, Content: dbtest.Ptr(name)})
		m["dm-"+name] = f.DMMessage(dbtest.DMMessageSeed{DMChannelID: dm, UserID: u1, Content: dbtest.Ptr(name)})
	}
	before, err := messages.ChangeLogHead(ctx)
	if err != nil {
		t.Fatal(err)
	}

	for _, name := range []string{"edited", "both"} {
		if err := messages.Update(ctx, &models.Message{ID: m[name], Content: dbtest.Ptr("new " + name)}); err != nil {
			t.Fatalf("edit %s: %v", name, err)
		}
		if _, err := dms.UpdateMessage(ctx, m["dm-"+name], &models.UpdateDMMessageRequest{Content: "new " + name}); err != nil {
			t.Fatalf("edit dm %s: %v", name, err)
		}
	}
	for _, name := range []string{"deleted", "both"} {
		if err := messages.Delete(ctx, &models.Message{ID: m[name], ChannelID: channel}); err != nil {
			t.Fatalf("delete %s: %v", name, err)
		}
		if _, err := dms.DeleteMessage(ctx, m["dm-"+name]); err != nil {
			t.Fatalf("delete dm %s: %v", name, err)
		}
	}

	changes, err := messages.Changes(ctx, channel, before, 50, false)
	if err != nil {
		t.Fatal(err)
	}
	dmChanges, err := dms.MessageChanges(ctx, dm, 0, 50, false)
	if err != nil {
		t.Fatal(err)
	}
	seq, _ := messages.ChangeLogHead(ctx)
	got := fmt.Sprint(len(changes.Edited), changes.Deleted, changes.Seq == seq, changes.Complete)
	want := fmt.Sprint(1, []string{m["both"], m["deleted"]}, true, true) // in the order they first changed
	if got != want {
		t.Fatalf("channel: got %s, want %s", got, want)
	}
	if *changes.Edited[0].Content != "new edited" {
		t.Fatalf("the edited message came back as %q", *changes.Edited[0].Content)
	}
	if len(dmChanges.Edited) != 1 || fmt.Sprint(dmChanges.Deleted) != fmt.Sprint([]string{m["dm-both"], m["dm-deleted"]}) {
		t.Fatalf("dm: %d edited, deleted %v", len(dmChanges.Edited), dmChanges.Deleted)
	}
}

// The feed answers at most limit rows, says where it stopped, and the next request goes on from there.
func TestChangeLog_PagesAndSaysWhereItStopped(t *testing.T) {
	f := dbtest.New(t)
	ctx := context.Background()
	channel := f.Channel("", "")
	repo := NewSQLiteMessageRepo(f.DB)
	var ids []string
	for i := 0; i < 3; i++ {
		id := f.Message(dbtest.MessageSeed{ChannelID: channel, Content: dbtest.Ptr("x")})
		if err := repo.Update(ctx, &models.Message{ID: id, Content: dbtest.Ptr(fmt.Sprint("e", i))}); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}

	first, err := repo.Changes(ctx, channel, 0, 2, false)
	if err != nil {
		t.Fatal(err)
	}
	rest, err := repo.Changes(ctx, channel, first.Seq, 2, false)
	if err != nil {
		t.Fatal(err)
	}

	if len(first.Edited) != 2 || !first.HasMore || len(rest.Edited) != 1 || rest.HasMore || rest.Edited[0].ID != ids[2] {
		t.Fatalf("first %d (more %v), rest %d (more %v)", len(first.Edited), first.HasMore, len(rest.Edited), rest.HasMore)
	}
}

// Rows past retention are pruned; a client asking after a pruned sequence learns the log is not complete for it.
func TestChangeLog_SaysItIsIncompleteForAClientBehindThePrune(t *testing.T) {
	f := dbtest.New(t)
	ctx := context.Background()
	channel := f.Channel("", "")
	repo := NewSQLiteMessageRepo(f.DB)
	old := f.Message(dbtest.MessageSeed{ChannelID: channel, Content: dbtest.Ptr("old")})
	recent := f.Message(dbtest.MessageSeed{ChannelID: channel, Content: dbtest.Ptr("recent")})
	for _, id := range []string{old, recent} {
		if err := repo.Update(ctx, &models.Message{ID: id, Content: dbtest.Ptr("edit")}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := f.DB.Exec(`UPDATE message_changes SET at = '2026-01-01 00:00:00' WHERE message_id = ?`, old); err != nil {
		t.Fatal(err)
	}

	if _, err := NewSQLiteChangeLogPruner(f.DB).PruneChanges(ctx, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)); err != nil {
		t.Fatal(err)
	}
	behind, err := repo.Changes(ctx, channel, 0, 50, false)
	if err != nil {
		t.Fatal(err)
	}
	var pruned int64
	if err := f.DB.QueryRow(`SELECT through_seq FROM message_change_pruned WHERE log = 'message_changes'`).Scan(&pruned); err != nil {
		t.Fatal(err)
	}
	current, err := repo.Changes(ctx, channel, pruned, 50, false)
	if err != nil {
		t.Fatal(err)
	}

	if behind.Complete || len(behind.Edited) != 1 || behind.Edited[0].ID != recent {
		t.Fatalf("behind the prune: complete %v, %d edited — want incomplete, the recent edit only", behind.Complete, len(behind.Edited))
	}
	if !current.Complete {
		t.Fatal("a client at the pruned sequence is told it missed something")
	}
}

// A ban that deletes a user's messages records each delete in its conversation's log.
func TestDeleteAllMessagesByUser_RecordsEveryDelete(t *testing.T) {
	f := dbtest.New(t)
	ctx := context.Background()
	channel := f.Channel("", "")
	author, other := f.User(""), f.User("")
	dm := f.DMChannel("", author, other)
	message := f.Message(dbtest.MessageSeed{ChannelID: channel, UserID: author, Content: dbtest.Ptr("x")})
	dmMessage := f.DMMessage(dbtest.DMMessageSeed{DMChannelID: dm, UserID: author, Content: dbtest.Ptr("x")})

	if _, err := NewSQLiteUserRepo(f.DB).DeleteAllMessagesByUser(ctx, author); err != nil {
		t.Fatal(err)
	}

	changes, err := NewSQLiteMessageRepo(f.DB).Changes(ctx, channel, 0, 50, false)
	if err != nil {
		t.Fatal(err)
	}
	dmChanges, err := NewSQLiteDMRepo(f.DB).MessageChanges(ctx, dm, 0, 50, false)
	if err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(changes.Deleted, dmChanges.Deleted) != fmt.Sprint([]string{message}, []string{dmMessage}) {
		t.Fatalf("deleted: channel %v, dm %v", changes.Deleted, dmChanges.Deleted)
	}
}

// A conversation that never changed, or whose rows were all pruned, is not behind the prune: its page's position is the
// log's head, and a feed answer with nothing left moves the client to the head, past other conversations' changes.
func TestChangeLog_KeepsAQuietConversationComplete(t *testing.T) {
	f := dbtest.New(t)
	ctx := context.Background()
	busy, quiet := f.Channel("", ""), f.Channel("", "")
	repo := NewSQLiteMessageRepo(f.DB)
	edit := func() {
		id := f.Message(dbtest.MessageSeed{ChannelID: busy, Content: dbtest.Ptr("x")})
		if err := repo.Update(ctx, &models.Message{ID: id, Content: dbtest.Ptr("edit")}); err != nil {
			t.Fatal(err)
		}
	}
	edit()
	if _, err := f.DB.Exec(`UPDATE message_changes SET at = '2026-01-01 00:00:00'`); err != nil {
		t.Fatal(err)
	}
	if _, err := NewSQLiteChangeLogPruner(f.DB).PruneChanges(ctx, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)); err != nil {
		t.Fatal(err)
	}

	position, err := repo.ChangeLogHead(ctx)
	if err != nil {
		t.Fatal(err)
	}
	edit()
	head, err := repo.ChangeLogHead(ctx)
	if err != nil {
		t.Fatal(err)
	}
	fed, err := repo.Changes(ctx, quiet, position, 50, false)
	if err != nil {
		t.Fatal(err)
	}

	if !fed.Complete {
		t.Fatalf("a quiet conversation read at %d is told it missed something", position)
	}
	if fed.Seq != head {
		t.Fatalf("the feed left the client at %d, want the head %d", fed.Seq, head)
	}
}

// The prune cut-off compares as the log writes its times: a row written in the cut-off's own second is kept.
func TestChangeLog_KeepsARowWrittenAtTheCutOff(t *testing.T) {
	f := dbtest.New(t)
	ctx := context.Background()
	channel := f.Channel("", "")
	repo := NewSQLiteMessageRepo(f.DB)
	id := f.Message(dbtest.MessageSeed{ChannelID: channel, Content: dbtest.Ptr("x")})
	if err := repo.Update(ctx, &models.Message{ID: id, Content: dbtest.Ptr("edit")}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.DB.Exec(`UPDATE message_changes SET at = '2026-06-01 00:00:00'`); err != nil {
		t.Fatal(err)
	}

	pruned, err := NewSQLiteChangeLogPruner(f.DB).PruneChanges(ctx, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC))

	if err != nil || pruned != 0 {
		t.Fatalf("pruned %d rows (%v), want the row at the cut-off kept", pruned, err)
	}
}

// The feed pages by log rows: a message edited many times takes as many rows, and what follows those rows comes in the
// next answer instead of being skipped by a jump to the head.
func TestChangeLog_PagesByRowsWhenAMessageChangesManyTimes(t *testing.T) {
	f := dbtest.New(t)
	ctx := context.Background()
	channel := f.Channel("", "")
	repo := NewSQLiteMessageRepo(f.DB)
	edited := f.Message(dbtest.MessageSeed{ChannelID: channel, Content: dbtest.Ptr("a")})
	deleted := f.Message(dbtest.MessageSeed{ChannelID: channel, Content: dbtest.Ptr("b")})
	for i := 0; i < 3; i++ {
		if err := repo.Update(ctx, &models.Message{ID: edited, Content: dbtest.Ptr(fmt.Sprint("edit ", i))}); err != nil {
			t.Fatal(err)
		}
	}
	if err := repo.Delete(ctx, &models.Message{ID: deleted, ChannelID: channel}); err != nil {
		t.Fatal(err)
	}

	var gone []string
	after, answers := int64(0), 0
	for more := true; more; answers++ {
		if answers > 5 {
			t.Fatal("the feed never ends")
		}
		changes, err := repo.Changes(ctx, channel, after, 2, false)
		if err != nil {
			t.Fatal(err)
		}
		gone = append(gone, changes.Deleted...)
		after, more = changes.Seq, changes.HasMore
	}

	if fmt.Sprint(gone) != fmt.Sprint([]string{deleted}) || answers != 2 {
		t.Fatalf("deleted %v over %d answers, want [%s] over two", gone, answers, deleted)
	}
}
