package services_test

import (
	"errors"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil"
)

// keepSticker puts a sticker into a new pack of the user without a file behind it.
func (x *groupFixture) keepSticker(user, id string) {
	x.t.Helper()
	x.exec(`INSERT OR IGNORE INTO sticker_files (id, sha256, file_url, file_size, mime_type, width, height, animated) VALUES (?1, ?1, '/api/files/stickers/ab/x.webp', 10, 'image/webp', 100, 90, 1)`, id)
	repo := repository.NewSQLiteStickerRepo(x.DB, 1<<30)
	pack, err := repo.CreatePack(x.ctx, user, "pack")
	x.check(err, nil)
	_, err = repo.Keep(x.ctx, user, pack.ID, id)
	x.check(err, nil)
}

func (x *groupFixture) sendSticker(chat *services.GroupChat, user, nonce, sticker string) (*models.GroupMessage, bool, error) {
	return chat.Send(x.ctx, user, x.groupID, models.SendGroupMessage{MembershipID: x.actor(user).Membership, ClientNonce: nonce, StickerID: sticker}, nil)
}

func TestGroupSticker_IsTheSameInEveryAnswer(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	chat := services.NewGroupChat(x.DB, &testutil.MockBroadcaster{}, groupGate{}, nil, 0, nil)
	x.keepSticker("a", "s1")
	want := models.MessageSticker{ID: "s1", FileURL: "/api/files/stickers/ab/x.webp", Width: 100, Height: 90, Animated: true}

	sent, created, err := x.sendSticker(chat, "a", "nonce-0001", "s1")

	if err != nil || !created || sent.Content != models.StickerText || sent.Sticker == nil || *sent.Sticker != want {
		t.Fatalf("answer %+v, %v, %v", sent, created, err)
	}
	if last := x.index("b")[0].LastMessage; !last.Sticker || last.Content != models.StickerText {
		t.Fatalf("list %+v", last)
	}
	reply := x.post(chat, "b", "nonce-0002", "a sticker reply", sent.ID)
	if !reply.Reply.Sticker || reply.Sticker != nil {
		t.Fatalf("quote %+v", reply)
	}
	page, err := chat.History(x.ctx, "c", x.groupID, models.GroupPageQuery{})
	x.check(err, nil)
	if got := page.Messages[len(page.Messages)-2].Sticker; got == nil || *got != want {
		t.Fatalf("page %+v", got)
	}
	found, err := chat.History(x.ctx, "c", x.groupID, models.GroupPageQuery{Search: "sticker"})
	x.check(err, nil)
	if len(found.Messages) != 1 || found.Messages[0].ID != reply.ID {
		t.Fatalf("search %+v", found.Messages)
	}
	if last := x.index("b")[0].LastMessage; last.Sticker {
		t.Fatalf("list after a text %+v", last)
	}
}

func TestGroupSticker_NeedsTheSendersOwnAndCannotBeEdited(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	chat := services.NewGroupChat(x.DB, &testutil.MockBroadcaster{}, groupGate{}, nil, 0, nil)
	x.keepSticker("a", "s1")

	if _, _, err := x.sendSticker(chat, "b", "nonce-0001", "s1"); !errors.Is(err, pkg.ErrBadRequest) || pkg.CodeOf(err) != pkg.CodeStickerUnavailable {
		t.Fatalf("somebody else's sticker: %v", err)
	}
	sent, _, err := x.sendSticker(chat, "a", "nonce-0002", "s1")
	x.check(err, nil)
	x.check(chat.Edit(x.ctx, x.actor("a"), sent.ID, "text"), pkg.ErrBadRequest)

	// The retry of a send whose sticker is gone from the pack answers the stored message.
	x.exec(`DELETE FROM sticker_packs`)
	again, created, err := x.sendSticker(chat, "a", "nonce-0002", "s1")
	if err != nil || created || again.ID != sent.ID || again.Sticker == nil {
		t.Fatalf("retry %+v, %v, %v", again, created, err)
	}
}

func TestGroupSticker_IsSavedByMembersOnlyAndForgottenWithItsMessage(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	chat := services.NewGroupChat(x.DB, &testutil.MockBroadcaster{}, groupGate{}, nil, 0, nil)
	x.keepSticker("a", "s1")
	repo := repository.NewSQLiteStickerRepo(x.DB, 1<<30)
	uses := func() (n int) {
		t.Helper()
		x.check(x.DB.QueryRow(`SELECT count(*) FROM group_dm_messages WHERE sticker_id IS NOT NULL`).Scan(&n), nil)
		return n
	}
	send := func(nonce string) string {
		t.Helper()
		sent, _, err := x.sendSticker(chat, "a", nonce, "s1")
		x.check(err, nil)
		return sent.ID
	}

	deleted, moderated := send("nonce-0001"), send("nonce-0002")
	send("nonce-0003")
	if id, err := repo.GroupMessageSticker(x.ctx, "b", deleted); err != nil || id != "s1" {
		t.Fatalf("member: %q, %v", id, err)
	}
	_, err := repo.GroupMessageSticker(x.ctx, "d", deleted)
	x.check(err, pkg.ErrNotFound)

	x.check(chat.Delete(x.ctx, x.actor("a"), deleted), nil)
	_, err = repo.GroupMessageSticker(x.ctx, "b", deleted)
	x.check(err, pkg.ErrNotFound)
	x.check(chat.DeleteAsModerator(x.ctx, moderated), nil)
	if uses() != 1 {
		t.Fatalf("%d messages still hold the sticker", uses())
	}
	_, err = repository.NewSQLiteUserRepo(x.DB).DeleteAllMessagesByUser(x.ctx, "a")
	x.check(err, nil)
	if uses() != 0 {
		t.Fatalf("%d messages of a banned user still hold the sticker", uses())
	}
}
