package services

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
	"github.com/akinalp/mqvi/ws"
)

// A stored change always reaches the conversation, whatever happens to the request that made it (design 304, S1–S9).
// These run the services on a real database and cut the request off right after the write.

// announceHub is recordingHub with alice and bob online on every server.
type announceHub struct{ recordingHub }

func (h *announceHub) GetOnlineUserIDsForServer(string) []string { return []string{"alice", "bob"} }

func (h *announceHub) BroadcastToUsers(userIDs []string, e ws.Event) {
	for _, id := range userIDs {
		h.BroadcastToUser(id, e)
	}
}

// payload is the event as the client reads it.
func payload(t *testing.T, e ws.Event) map[string]any {
	t.Helper()
	raw, err := json.Marshal(e.Data)
	if err != nil {
		t.Fatalf("encode %s: %v", e.Op, err)
	}
	var data map[string]any
	if err := json.Unmarshal(raw, &data); err != nil {
		t.Fatalf("decode %s: %v", e.Op, err)
	}
	return data
}

// The hangup* repositories end the request's context the moment the row is stored.
type hangupMessages struct {
	repository.MessageRepository
	hangup func()
}

func (r hangupMessages) Create(ctx context.Context, m *models.Message) error {
	defer r.hangup()
	return r.MessageRepository.Create(ctx, m)
}

func (r hangupMessages) Update(ctx context.Context, m *models.Message) error {
	defer r.hangup()
	return r.MessageRepository.Update(ctx, m)
}

func (r hangupMessages) Delete(ctx context.Context, m *models.Message) error {
	defer r.hangup()
	return r.MessageRepository.Delete(ctx, m)
}

type hangupReactions struct {
	repository.ReactionRepository
	hangup func()
}

func (r hangupReactions) Toggle(ctx context.Context, messageID, userID, emoji string) (*models.ReactionChange, error) {
	defer r.hangup()
	return r.ReactionRepository.Toggle(ctx, messageID, userID, emoji)
}

type hangupPins struct {
	repository.PinRepository
	hangup func()
}

func (r hangupPins) Pin(ctx context.Context, pin *models.PinnedMessage) (*models.Message, error) {
	defer r.hangup()
	return r.PinRepository.Pin(ctx, pin)
}

func (r hangupPins) Unpin(ctx context.Context, messageID string) (models.ChangePosition, error) {
	defer r.hangup()
	return r.PinRepository.Unpin(ctx, messageID)
}

type hangupDMs struct {
	repository.DMRepository
	hangup func()
}

func (r hangupDMs) CreateMessage(ctx context.Context, m *models.DMMessage) error {
	defer r.hangup()
	return r.DMRepository.CreateMessage(ctx, m)
}

func (r hangupDMs) UpdateMessage(ctx context.Context, id string, req *models.UpdateDMMessageRequest) (*models.DMMessage, error) {
	defer r.hangup()
	return r.DMRepository.UpdateMessage(ctx, id, req)
}

func (r hangupDMs) DeleteMessage(ctx context.Context, id string) (models.ChangePosition, error) {
	defer r.hangup()
	return r.DMRepository.DeleteMessage(ctx, id)
}

func (r hangupDMs) ToggleReaction(ctx context.Context, messageID, userID, emoji string) (*models.ReactionChange, error) {
	defer r.hangup()
	return r.DMRepository.ToggleReaction(ctx, messageID, userID, emoji)
}

func (r hangupDMs) PinMessage(ctx context.Context, id string) (*models.DMMessage, error) {
	defer r.hangup()
	return r.DMRepository.PinMessage(ctx, id)
}

func (r hangupDMs) UnpinMessage(ctx context.Context, id string) (models.ChangePosition, error) {
	defer r.hangup()
	return r.DMRepository.UnpinMessage(ctx, id)
}

// announceFixture is a channel and a DM of alice and bob, with every message service on one real database.
type announceFixture struct {
	*dbtest.Fixture
	hub       *announceHub
	perms     *testutil.MockChannelPermResolver
	server    string
	channel   string
	dm        string
	messages  *messageService
	reactions ReactionService
	pins      PinService
	dms       *dmService
}

const readAndSend = models.PermViewChannel | models.PermReadMessages | models.PermSendMessages

// newAnnounceFixture calls hangup right after each write.
func newAnnounceFixture(t *testing.T, hangup func()) *announceFixture {
	t.Helper()
	f := &announceFixture{Fixture: dbtest.New(t), hub: &announceHub{}}
	f.User("alice")
	f.User("bob")
	f.server = f.Server(dbtest.ServerSeed{OwnerID: "alice"})
	f.channel = f.Channel("", f.server)
	f.dm = f.DMChannel("", "alice", "bob")
	f.perms = &testutil.MockChannelPermResolver{
		ResolveChannelPermissionsFn: func(context.Context, string, string) (models.Permission, error) { return readAndSend, nil },
		FilterUsersWithPermissionFn: func(_ context.Context, _ string, users []string, _ models.Permission) ([]string, error) {
			return users, nil
		},
	}
	messages := hangupMessages{repository.NewSQLiteMessageRepo(f.DB), hangup}
	channels := repository.NewSQLiteChannelRepo(f.DB)
	users := repository.NewSQLiteUserRepo(f.DB)
	reactions := hangupReactions{repository.NewSQLiteReactionRepo(f.DB), hangup}
	f.messages = NewMessageService(
		messages, repository.NewSQLiteAttachmentRepo(f.DB), channels, users,
		repository.NewSQLiteMentionRepo(f.DB), repository.NewSQLiteRoleMentionRepo(f.DB), repository.NewSQLiteRoleRepo(f.DB),
		reactions, f.hub, f.perms, &testutil.MockFileURLSigner{}, &testutil.MockFileDeleter{},
		&testutil.MockStorageService{}, stubServerEncryption{},
	).(*messageService)
	f.reactions = NewReactionService(reactions, messages, channels, f.hub, f.perms)
	f.pins = NewPinService(hangupPins{repository.NewSQLitePinRepo(f.DB), hangup}, messages, channels, f.hub, f.perms, &testutil.MockFileURLSigner{})
	f.dms = &dmService{
		dmRepo: hangupDMs{repository.NewSQLiteDMRepo(f.DB), hangup}, userRepo: users, hub: f.hub,
		blockChecker: fixedBlock{}, urlSigner: &testutil.MockFileURLSigner{}, fileDeleter: &testutil.MockFileDeleter{},
		storageService: &testutil.MockStorageService{},
		relations:      NewRelations(repository.NewSQLiteFriendshipRepo(f.DB), &testutil.MockEventPublisher{}),
	}
	return f
}

func (f *announceFixture) count(t *testing.T, query string, args ...any) (n int64) {
	t.Helper()
	if err := f.DB.QueryRow(query, args...).Scan(&n); err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	return n
}

func (f *announceFixture) channelMessage() string {
	return f.Message(dbtest.MessageSeed{ChannelID: f.channel, UserID: "alice", Content: ptr("old")})
}

func (f *announceFixture) dmMessage() string {
	return f.DMMessage(dbtest.DMMessageSeed{DMChannelID: f.dm, UserID: "alice", Content: ptr("old")})
}

func TestStoredChange_IsAnnouncedWithItsPositionWhenTheSenderHangsUp(t *testing.T) {
	tests := []struct {
		name string
		op   string
		log  string
		act  func(ctx context.Context, f *announceFixture) error
	}{
		{"channel send", ws.OpMessageCreate, "message_changes", func(ctx context.Context, f *announceFixture) error {
			_, _, err := f.messages.Create(ctx, f.channel, "alice", &models.CreateMessageRequest{Content: "hi"}, nil)
			return err
		}},
		{"channel edit", ws.OpMessageUpdate, "message_changes", func(ctx context.Context, f *announceFixture) error {
			_, err := f.messages.Update(ctx, f.server, f.channelMessage(), "alice", &models.UpdateMessageRequest{Content: "new"})
			return err
		}},
		{"channel delete", ws.OpMessageDelete, "message_changes", func(ctx context.Context, f *announceFixture) error {
			return f.messages.Delete(ctx, f.server, f.channelMessage(), "alice", 0)
		}},
		{"channel reaction", ws.OpReactionUpdate, "message_changes", func(ctx context.Context, f *announceFixture) error {
			return f.reactions.ToggleReaction(ctx, f.channelMessage(), "alice", "👍")
		}},
		{"channel pin", ws.OpMessagePin, "message_changes", func(ctx context.Context, f *announceFixture) error {
			_, err := f.pins.Pin(ctx, f.server, f.channelMessage(), f.channel, "alice")
			return err
		}},
		{"channel unpin", ws.OpMessageUnpin, "message_changes", func(ctx context.Context, f *announceFixture) error {
			id := f.channelMessage()
			if _, err := repository.NewSQLitePinRepo(f.DB).Pin(ctx, &models.PinnedMessage{MessageID: id, ChannelID: f.channel, PinnedBy: "alice"}); err != nil {
				return err
			}
			return f.pins.Unpin(ctx, f.server, id, f.channel)
		}},
		{"dm send", ws.OpDMMessageCreate, "dm_message_changes", func(ctx context.Context, f *announceFixture) error {
			_, _, err := f.dms.SendMessage(ctx, "alice", f.dm, &models.CreateDMMessageRequest{Content: "hi"}, nil)
			return err
		}},
		{"dm edit", ws.OpDMMessageUpdate, "dm_message_changes", func(ctx context.Context, f *announceFixture) error {
			_, err := f.dms.EditMessage(ctx, "alice", f.dmMessage(), &models.UpdateDMMessageRequest{Content: "new"})
			return err
		}},
		{"dm delete", ws.OpDMMessageDelete, "dm_message_changes", func(ctx context.Context, f *announceFixture) error {
			return f.dms.DeleteMessage(ctx, "alice", f.dmMessage())
		}},
		{"dm reaction", ws.OpDMReactionUpdate, "dm_message_changes", func(ctx context.Context, f *announceFixture) error {
			return f.dms.ToggleReaction(ctx, "alice", f.dmMessage(), "👍")
		}},
		{"dm pin", ws.OpDMMessagePin, "dm_message_changes", func(ctx context.Context, f *announceFixture) error {
			return f.dms.PinMessage(ctx, "alice", f.dmMessage())
		}},
		{"dm unpin", ws.OpDMMessageUnpin, "dm_message_changes", func(ctx context.Context, f *announceFixture) error {
			return f.dms.UnpinMessage(ctx, "alice", f.dmMessage())
		}},
		{"dm call log", ws.OpDMMessageCreate, "dm_message_changes", func(ctx context.Context, f *announceFixture) error {
			return f.dms.CreateCallLog(ctx, "alice", "bob", models.CallMeta{CallerID: "alice", CallType: "voice", Outcome: "missed"})
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			f := newAnnounceFixture(t, cancel)

			err := tt.act(ctx, f)

			if err != nil {
				t.Fatalf("the change was stored but answered as failed: %v", err)
			}
			events := f.hub.eventsFor("bob", tt.op)
			if len(events) != 1 {
				t.Fatalf("bob got %d %s events, want 1", len(events), tt.op)
			}
			var seq, previous int64
			if err := f.DB.QueryRow(`SELECT MAX(seq), COALESCE((SELECT MAX(seq) FROM `+tt.log+` WHERE seq < (SELECT MAX(seq) FROM `+tt.log+`)), 0) FROM `+tt.log).
				Scan(&seq, &previous); err != nil {
				t.Fatalf("read the log: %v", err)
			}
			data := payload(t, events[0])
			if data["change_seq"] != float64(seq) || data["prev_seq"] != float64(previous) {
				t.Fatalf("event at %v after %v, the log says %d after %d", data["change_seq"], data["prev_seq"], seq, previous)
			}
		})
	}
}

// Wherever the sender's connection breaks, a message is stored exactly when it is announced.
func TestSend_StoresAMessageExactlyWhenItAnnouncesItWhateverBreaksOff(t *testing.T) {
	f := newAnnounceFixture(t, func() {})
	if _, err := f.DB.Exec(`INSERT INTO channel_reads (user_id, channel_id, unread_count) VALUES ('bob', ?, 0)`, f.channel); err != nil {
		t.Fatal(err)
	}
	sends := []func(ctx context.Context){
		func(ctx context.Context) {
			_, _, _ = f.messages.Create(ctx, f.channel, "alice", &models.CreateMessageRequest{Content: "hi"}, nil)
		},
		func(ctx context.Context) {
			_, _, _ = f.dms.SendMessage(ctx, "alice", f.dm, &models.CreateDMMessageRequest{Content: "hi"}, nil)
		},
	}
	const writers, perWriter = 4, 60
	for _, send := range sends {
		// The cut lands anywhere in a send, on any machine: measured, not guessed.
		start := time.Now()
		for range 5 {
			send(context.Background())
		}
		longest := int64(time.Since(start)) / 5 * 2 * writers
		var wg sync.WaitGroup
		for range writers {
			wg.Go(func() {
				for range perWriter {
					ctx, cancel := context.WithTimeout(context.Background(), time.Duration(rand.Int64N(longest)))
					send(ctx)
					cancel()
				}
			})
		}
		wg.Wait()
	}

	for _, kind := range []struct{ op, rows string }{
		{ws.OpMessageCreate, `SELECT id FROM messages ORDER BY id`},
		{ws.OpDMMessageCreate, `SELECT id FROM dm_messages ORDER BY id`},
	} {
		rows, err := f.DB.Query(kind.rows)
		if err != nil {
			t.Fatal(err)
		}
		var stored []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				t.Fatal(err)
			}
			stored = append(stored, id)
		}
		if err := rows.Close(); err != nil {
			t.Fatal(err)
		}
		var announced []string
		for _, e := range f.hub.eventsFor("bob", kind.op) {
			announced = append(announced, payload(t, e)["id"].(string))
		}
		slices.Sort(announced)
		if len(stored) <= 5 || len(stored) >= 5+writers*perWriter {
			t.Fatalf("%s: %d stored; the test needs both sends that finished and sends that were cut off", kind.op, len(stored))
		}
		if !slices.Equal(stored, announced) {
			t.Fatalf("%s: %d stored, %d announced, or not the same ones", kind.op, len(stored), len(announced))
		}
	}
	if unread, stored := f.count(t, `SELECT unread_count FROM channel_reads WHERE user_id = 'bob'`), f.count(t, `SELECT COUNT(*) FROM messages`); unread != stored {
		t.Fatalf("%d messages stored, %d counted unread", stored, unread)
	}
}

func TestStoredMessage_IsAnnouncedWhenTheAudienceReadFailsOnce(t *testing.T) {
	for _, tt := range []struct {
		name     string
		failures int
		want     int
	}{
		{"should announce when a later attempt succeeds", audienceAttempts - 1, 1},
		{"should tell nobody when every attempt fails", audienceAttempts, 0},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newAnnounceFixture(t, func() {})
			reads := 0
			f.perms.FilterUsersWithPermissionFn = func(_ context.Context, _ string, users []string, _ models.Permission) ([]string, error) {
				if reads++; reads <= tt.failures {
					return nil, errors.New("database is locked")
				}
				return users, nil
			}

			_, _, err := f.messages.Create(context.Background(), f.channel, "alice", &models.CreateMessageRequest{Content: "hi"}, nil)

			if got := len(f.hub.eventsFor("bob", ws.OpMessageCreate)); err != nil || got != tt.want {
				t.Fatalf("err %v, %d events; want %d", err, got, tt.want)
			}
		})
	}
}

// adminUsers announces to the fixture's hub.
func (f *announceFixture) adminUsers() AdminUserService {
	hub := &testutil.MockEventPublisher{}
	notifier := NewConversationNotifier(f.hub, repository.NewSQLiteChannelRepo(f.DB), f.perms, repository.NewSQLiteDMRepo(f.DB))
	return NewAdminUserService(f.DB, repository.NewSQLiteUserRepo(f.DB), nil, repository.NewSQLiteServerRepo(f.DB), hub, &fakeServerDisconnector{}, nil,
		NewFileCleanupService(f.DB, nil, nil, nil, nil), notifier)
}

// hintsTo is the position each conversation was hinted at, and how many hints there were.
func (f *announceFixture) hintsTo(t *testing.T, userID string) (map[string]float64, int) {
	t.Helper()
	hints := map[string]float64{}
	events := f.hub.eventsFor(userID, ws.OpConversationChanged)
	for _, e := range events {
		data := payload(t, e)
		id, ok := data["channel_id"].(string)
		if !ok {
			id = data["dm_channel_id"].(string)
		}
		hints[id] = data["change_seq"].(float64)
	}
	return hints, len(events)
}

// A ban that deletes a user's messages tells each conversation once, with the position its deletes reached.
func TestPlatformBan_TellsEveryConversationItDeletedMessagesFrom(t *testing.T) {
	f := newAnnounceFixture(t, func() {})
	f.User("admin")
	for range 3 {
		f.Message(dbtest.MessageSeed{ChannelID: f.channel, UserID: "bob", Content: ptr("x")})
		f.DMMessage(dbtest.DMMessageSeed{DMChannelID: f.dm, UserID: "bob", Content: ptr("x")})
	}
	untouched := f.Channel("", f.server)
	f.Message(dbtest.MessageSeed{ChannelID: untouched, UserID: "alice", Content: ptr("x")})
	admin := f.adminUsers()

	if err := admin.PlatformBanUser(context.Background(), "admin", "bob", "", true); err != nil {
		t.Fatal(err)
	}

	hints, events := f.hintsTo(t, "alice")
	want := map[string]float64{
		f.channel: float64(f.count(t, `SELECT MAX(seq) FROM message_changes`)),
		f.dm:      float64(f.count(t, `SELECT MAX(seq) FROM dm_message_changes`)),
	}
	if events != 2 || fmt.Sprint(hints) != fmt.Sprint(want) {
		t.Fatalf("alice got %d hints %v, want one per conversation %v", events, hints, want)
	}
}

// A deleted account takes its reactions and pins from messages that stay: those conversations are told, and the feed
// gives what is left (S8).
func TestAccountDeletion_TellsEveryConversationThatLostAReactionOrAPin(t *testing.T) {
	ctx := context.Background()
	for name, remove := range map[string]func(f *announceFixture, admin AdminUserService) error{
		"by an admin": func(_ *announceFixture, admin AdminUserService) error {
			return admin.HardDeleteUser(ctx, "admin", "bob", "")
		},
		"by its time running out": func(f *announceFixture, admin AdminUserService) error {
			if _, err := f.DB.Exec(`UPDATE users SET deleted_at = datetime('now', '-400 days') WHERE id = 'bob'`); err != nil {
				return err
			}
			return admin.ExpireSoftDeletedUser(ctx, "bob")
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newAnnounceFixture(t, func() {})
			f.User("admin")
			messages, dms := repository.NewSQLiteMessageRepo(f.DB), repository.NewSQLiteDMRepo(f.DB)
			reacted, dmReacted := f.channelMessage(), f.dmMessage()
			pinnedIn := f.Channel("", f.server)
			pinned := f.Message(dbtest.MessageSeed{ChannelID: pinnedIn, UserID: "alice", Content: ptr("x")})
			untouched := f.Channel("", f.server)
			f.Message(dbtest.MessageSeed{ChannelID: untouched, UserID: "alice", Content: ptr("x")})
			_, err1 := repository.NewSQLiteReactionRepo(f.DB).Toggle(ctx, reacted, "bob", "👍")
			_, err2 := dms.ToggleReaction(ctx, dmReacted, "bob", "👍")
			_, err3 := repository.NewSQLitePinRepo(f.DB).Pin(ctx, &models.PinnedMessage{MessageID: pinned, ChannelID: pinnedIn, PinnedBy: "bob"})
			head, err4 := messages.ChangeLogHead(ctx)
			dmHead, err5 := dms.MessageChangeLogHead(ctx)
			if err := errors.Join(err1, err2, err3, err4, err5); err != nil {
				t.Fatal(err)
			}

			if err := remove(f, f.adminUsers()); err != nil {
				t.Fatal(err)
			}

			channel, err1 := messages.Changes(ctx, f.channel, head, 50, true)
			pins, err2 := messages.Changes(ctx, pinnedIn, head, 50, true)
			dm, err3 := dms.MessageChanges(ctx, f.dm, dmHead, 50, true)
			if err := errors.Join(err1, err2, err3); err != nil {
				t.Fatal(err)
			}
			if len(channel.Edited) != 1 || channel.Edited[0].ID != reacted || len(dm.Edited) != 1 || dm.Edited[0].ID != dmReacted || pins.PinsChanged == nil || !*pins.PinsChanged {
				t.Fatalf("channel %+v, dm %+v, pins changed %v", channel.Edited, dm.Edited, pins.PinsChanged)
			}
			hints, events := f.hintsTo(t, "alice")
			lastIn := func(id string) float64 {
				return float64(f.count(t, `SELECT MAX(seq) FROM message_changes WHERE channel_id = ?`, id))
			}
			want := map[string]float64{f.channel: lastIn(f.channel), pinnedIn: lastIn(pinnedIn), f.dm: float64(f.count(t, `SELECT MAX(seq) FROM dm_message_changes`))}
			if events != 3 || fmt.Sprint(hints) != fmt.Sprint(want) {
				t.Fatalf("alice got %d hints %v, want one per conversation %v", events, hints, want)
			}
		})
	}
}
