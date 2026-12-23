package services

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/ws"
)

func asJSON(t *testing.T, v any) string {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// fileSend drives a send with two files through either conversation kind; meanwhile runs once the files are stored.
type fileSend func(ctx context.Context, nonce string, storeErr error, meanwhile func()) (id string, urls []string, repeat bool, err error)

func fileSends(f *announceFixture) map[string]fileSend {
	return map[string]fileSend{
		"channel": func(ctx context.Context, nonce string, storeErr error, meanwhile func()) (string, []string, bool, error) {
			msg, repeat, err := f.messages.Create(ctx, f.channel, "alice", &models.CreateMessageRequest{ClientNonce: nonce, HasFiles: true},
				func(_ context.Context, id string) ([]models.Attachment, error) {
					meanwhile()
					return []models.Attachment{
						{Filename: "1", FileURL: "/" + id + "/1", ThumbURL: ptr("/" + id + "/1t")}, {Filename: "2", FileURL: "/" + id + "/2"},
					}, storeErr
				})
			if err != nil {
				return "", nil, repeat, err
			}
			var urls []string
			for _, a := range msg.Attachments {
				urls = append(urls, a.FileURL)
			}
			return msg.ID, urls, repeat, nil
		},
		"dm": func(ctx context.Context, nonce string, storeErr error, meanwhile func()) (string, []string, bool, error) {
			msg, repeat, err := f.dms.SendMessage(ctx, "alice", f.dm, &models.CreateDMMessageRequest{ClientNonce: nonce, HasFiles: true},
				func(_ context.Context, id string) ([]models.DMAttachment, error) {
					meanwhile()
					return []models.DMAttachment{
						{Filename: "1", FileURL: "/" + id + "/1", ThumbURL: ptr("/" + id + "/1t")}, {Filename: "2", FileURL: "/" + id + "/2"},
					}, storeErr
				})
			if err != nil {
				return "", nil, repeat, err
			}
			var urls []string
			for _, a := range msg.Attachments {
				urls = append(urls, a.FileURL)
			}
			return msg.ID, urls, repeat, nil
		},
	}
}

// recordDeletedFiles makes the fixture's services tell which files they deleted.
func recordDeletedFiles(f *announceFixture) *[]string {
	var deleted []string
	files := &testutil.MockFileDeleter{DeleteFromURLFn: func(url string) { deleted = append(deleted, url) }}
	f.messages.fileDeleter, f.dms.fileDeleter = files, files
	return &deleted
}

const storedMessages = `SELECT (SELECT COUNT(*) FROM messages) + (SELECT COUNT(*) FROM dm_messages)`

func TestSendWithFiles_AnnouncesTheMessageWithItsFilesInOrder(t *testing.T) {
	for kind, op := range map[string]string{"channel": ws.OpMessageCreate, "dm": ws.OpDMMessageCreate} {
		t.Run(kind, func(t *testing.T) {
			f := newAnnounceFixture(t, func() {})
			deleted := recordDeletedFiles(f)

			id, urls, _, err := fileSends(f)[kind](context.Background(), "", nil, func() {})

			if err != nil || !slices.Equal(urls, []string{"/" + id + "/1", "/" + id + "/2"}) || len(*deleted) != 0 {
				t.Fatalf("message %q with files %v (%v), deleted %v", id, urls, err, *deleted)
			}
			events := f.hub.eventsFor("bob", op)
			if len(events) != 1 {
				t.Fatalf("%d events, want one", len(events))
			}
			if got := payload(t, events[0])["attachments"].([]any); len(got) != 2 {
				t.Fatalf("announced with %d files, want 2", len(got))
			}
		})
	}
}

// A send that stores no message leaves nothing behind: no row, no event, no file.
func TestSendWithFiles_LeavesNothingBehindWhenItIsNotStored(t *testing.T) {
	uploadFailed := errors.New("disk full")
	tests := []struct {
		name      string
		kind      string
		storeErr  error
		meanwhile func(f *announceFixture)
		want      error
	}{
		{"channel upload fails", "channel", uploadFailed, func(*announceFixture) {}, uploadFailed},
		{"dm upload fails", "dm", uploadFailed, func(*announceFixture) {}, uploadFailed},
		{"channel permission is taken away while the files are stored", "channel", nil, func(f *announceFixture) {
			f.perms.ResolveChannelPermissionsFn = func(context.Context, string, string) (models.Permission, error) {
				return models.PermViewChannel | models.PermReadMessages, nil
			}
		}, pkg.ErrForbidden},
		{"dm partner blocks the sender while the files are stored", "dm", nil, func(f *announceFixture) {
			f.dms.blockChecker = fixedBlock{blocked: true}
		}, pkg.ErrForbidden},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newAnnounceFixture(t, func() {})
			deleted := recordDeletedFiles(f)

			_, _, repeat, err := fileSends(f)[tt.kind](context.Background(), "", tt.storeErr, func() { tt.meanwhile(f) })

			if !errors.Is(err, tt.want) || repeat {
				t.Fatalf("err = %v (repeat %v), want %v", err, repeat, tt.want)
			}
			if n := f.count(t, storedMessages); n != 0 || len(f.hub.sent) != 0 || len(*deleted) != 3 {
				t.Fatalf("%d messages, %d events, deleted %v; want none, none and all three files", n, len(f.hub.sent), *deleted)
			}
		})
	}
}

// A copy of the send wins while this one stores its files: this one answers with the winner and deletes its own files.
func TestSendWithFiles_AnswersWithTheWinnerAndDeletesItsOwnFilesWhenItLosesTheRace(t *testing.T) {
	for _, kind := range []string{"channel", "dm"} {
		t.Run(kind, func(t *testing.T) {
			f := newAnnounceFixture(t, func() {})
			deleted := recordDeletedFiles(f)
			send, ctx := fileSends(f)[kind], context.Background()
			var winner string

			id, urls, repeat, err := send(ctx, "nonce-race-1", nil, func() {
				var winErr error
				if winner, _, _, winErr = send(ctx, "nonce-race-1", nil, func() {}); winErr != nil {
					t.Errorf("the first copy failed: %v", winErr)
				}
			})

			if err != nil || !repeat || id != winner || len(urls) != 2 {
				t.Fatalf("got %q with %v (repeat %v, %v), want the winner %q", id, urls, repeat, err, winner)
			}
			if n := f.count(t, storedMessages); n != 1 || len(f.hub.eventsFor("bob", map[string]string{"channel": ws.OpMessageCreate, "dm": ws.OpDMMessageCreate}[kind])) != 1 {
				t.Fatalf("%d messages stored or not announced once", n)
			}
			for _, url := range *deleted {
				if slices.Contains(urls, url) {
					t.Fatalf("a file of the stored message was deleted: %v", *deleted)
				}
			}
			if len(*deleted) != 3 {
				t.Fatalf("deleted %v, want the loser's three files", *deleted)
			}
		})
	}
}

type failingMentionUsers struct{ repository.UserRepository }

func (failingMentionUsers) GetByID(context.Context, string) (*models.User, error) {
	return nil, errors.New("database is locked")
}

// A mention that could not be looked up is not "no such user": the message would be stored without it, for good.
func TestSend_FailsWhenAMentionCannotBeLookedUp(t *testing.T) {
	f := newAnnounceFixture(t, func() {})
	f.messages.userRepo = failingMentionUsers{f.messages.userRepo}

	_, _, err := f.messages.Create(context.Background(), f.channel, "alice", &models.CreateMessageRequest{Content: "hi <@bob>"}, nil)

	if err == nil || f.count(t, storedMessages) != 0 {
		t.Fatalf("err = %v with %d stored; want an error the sender can retry and nothing stored", err, f.count(t, storedMessages))
	}
}

type yesFriends struct{ friends bool }

func (y yesFriends) AreFriends(context.Context, string, string) (bool, error) { return y.friends, nil }

// The message that starts a request and the pending state it brings are one change: both are stored and both announced.
func TestDMSend_StartsARequestTogetherWithItsMessage(t *testing.T) {
	f := newAnnounceFixture(t, func() {})
	f.dms.friendChecker = yesFriends{friends: false}
	if _, err := f.DB.Exec(`UPDATE users SET dm_privacy = 'message_request' WHERE id = 'bob'`); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	_, _, err := f.dms.SendMessage(ctx, "alice", f.dm, &models.CreateDMMessageRequest{Content: "hi"}, nil)
	_, _, second := f.dms.SendMessage(ctx, "alice", f.dm, &models.CreateDMMessageRequest{Content: "again"}, nil)

	var status, initiator string
	if err := f.DB.QueryRow(`SELECT status, initiated_by FROM dm_channels WHERE id = ?`, f.dm).Scan(&status, &initiator); err != nil {
		t.Fatal(err)
	}
	if err != nil || status != models.DMStatusPending || initiator != "alice" {
		t.Fatalf("first message: %v, conversation %s by %s; want pending by alice", err, status, initiator)
	}
	if !errors.Is(second, pkg.ErrForbidden) || f.count(t, storedMessages) != 1 {
		t.Fatalf("second message: %v with %d stored; want it refused until bob answers", second, f.count(t, storedMessages))
	}
	got := fmt.Sprint(len(f.hub.eventsFor("bob", ws.OpDMMessageCreate)), len(f.hub.eventsFor("bob", ws.OpDMChannelStatusChange)))
	if got != "1 1" {
		t.Fatalf("bob got %s message and status events, want one each", got)
	}
}
