package services

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
	"github.com/akinalp/mqvi/ws"
)

// receiptFixture is one accepted DM between alice, who writes, and bob, who reads, on a real database.
type receiptFixture struct {
	*dbtest.Fixture
	t   *testing.T
	ctx context.Context
	svc *dmService
	hub *recordingHub
}

func newReceiptFixture(t *testing.T) *receiptFixture {
	t.Helper()
	f := dbtest.New(t)
	f.User("alice")
	f.User("bob")
	f.DMChannel("c1", "alice", "bob")
	hub := &recordingHub{}
	return &receiptFixture{Fixture: f, t: t, ctx: t.Context(), hub: hub, svc: &dmService{
		dmRepo: repository.NewSQLiteDMRepo(f.DB), userRepo: repository.NewSQLiteUserRepo(f.DB), hub: hub,
		urlSigner: &testutil.MockFileURLSigner{},
		relations: NewRelations(repository.NewSQLiteFriendshipRepo(f.DB), &testutil.MockEventPublisher{}),
	}}
}

func (f *receiptFixture) exec(query string, args ...any) {
	f.t.Helper()
	if _, err := f.DB.Exec(query, args...); err != nil {
		f.t.Fatalf("%s: %v", query, err)
	}
}

func (f *receiptFixture) setting(user string, on bool) {
	f.t.Helper()
	if _, err := f.svc.userRepo.UpdateProfile(f.ctx, user, &models.UpdateProfileRequest{ReadReceipts: &on}); err != nil {
		f.t.Fatalf("set %s's read receipts: %v", user, err)
	}
}

func (f *receiptFixture) block(blocker, blocked string) {
	f.t.Helper()
	f.exec(`INSERT INTO friendships (id, user_id, friend_id, status) VALUES (?, ?, ?, 'blocked')`, blocker+blocked, blocker, blocked)
}

func (f *receiptFixture) send(id string) string {
	f.t.Helper()
	return f.DMMessage(dbtest.DMMessageSeed{ID: id, DMChannelID: "c1", UserID: "alice", Content: dbtest.Ptr(id)})
}

func (f *receiptFixture) read(user, message string) {
	f.t.Helper()
	if _, err := f.svc.MarkRead(f.ctx, user, "c1", message); err != nil {
		f.t.Fatalf("%s reads %q: %v", user, message, err)
	}
}

// announced is the messages alice's devices were told bob has read up to.
func (f *receiptFixture) announced() []string {
	f.t.Helper()
	ids := []string{}
	for _, e := range f.hub.eventsFor("alice", ws.OpDMReadReceipt) {
		data := payload(f.t, e)
		if data["dm_channel_id"] != "c1" || data["created_at"] == "" || len(data) != 3 {
			f.t.Fatalf("receipt carried %v", data)
		}
		ids = append(ids, data["message_id"].(string))
	}
	return ids
}

// blue is the messages alice sees as read when she loads the conversation.
func (f *receiptFixture) blue() []string {
	f.t.Helper()
	page, err := f.svc.GetMessages(f.ctx, "alice", "c1", "", 50)
	if err != nil {
		f.t.Fatalf("GetMessages: %v", err)
	}
	ids := []string{}
	for _, m := range page.Messages {
		if (m.Read != nil) != (m.UserID == "alice") {
			f.t.Fatalf("%s by %s carries read=%v; only one's own messages have it", m.ID, m.UserID, m.Read)
		}
		if m.Read != nil && *m.Read {
			ids = append(ids, m.ID)
		}
	}
	return ids
}

func (f *receiptFixture) want(what string, got []string, want ...string) {
	f.t.Helper()
	if !slices.Equal(got, want) {
		f.t.Errorf("%s: %v, want %v", what, got, want)
	}
}

func TestReadReceipt_IsSharedOnlyWhenBothSidesAllowIt(t *testing.T) {
	for _, tc := range []struct {
		name   string
		set    func(f *receiptFixture)
		shared bool
	}{
		{"both on, the default", func(*receiptFixture) {}, true},
		{"reader off", func(f *receiptFixture) { f.setting("bob", false) }, false},
		{"sender off", func(f *receiptFixture) { f.setting("alice", false) }, false},
		{"both off", func(f *receiptFixture) { f.setting("alice", false); f.setting("bob", false) }, false},
		{"off and on again", func(f *receiptFixture) { f.setting("bob", false); f.setting("bob", true) }, true},
		{"request not accepted", func(f *receiptFixture) {
			f.exec(`UPDATE dm_channels SET status = 'pending', initiated_by = 'alice'`)
		}, false},
		{"reader blocked the sender", func(f *receiptFixture) { f.block("bob", "alice") }, false},
		{"sender blocked the reader", func(f *receiptFixture) { f.block("alice", "bob") }, false},
		{"reader blocked someone else", func(f *receiptFixture) { f.User("eve"); f.block("bob", "eve") }, true},
	} {
		for _, all := range []bool{false, true} { // opened, or "mark as read" from the list
			t.Run(tc.name+map[bool]string{false: "/opened", true: "/mark as read"}[all], func(t *testing.T) {
				f := newReceiptFixture(t)
				m1 := f.send("m1")
				tc.set(f)

				f.read("bob", map[bool]string{false: m1, true: ""}[all])

				want := []string{}
				if tc.shared {
					want = append(want, m1)
				}
				f.want("announced", f.announced(), want...)
				f.want("read in the page", f.blue(), want...)
				if n := len(f.hub.eventsFor("bob", ws.OpDMRead)); n != 1 {
					t.Errorf("bob's own devices got %d dm_read events, want 1 whatever the settings", n)
				}
				if n, err := f.svc.dmRepo.CountUnread(f.ctx, "bob", "c1"); err != nil || n != 0 {
					t.Errorf("bob's unread = %d, %v; want 0 whatever the settings", n, err)
				}
				if n := len(f.hub.eventsFor("bob", ws.OpDMReadReceipt)); n != 0 {
					t.Errorf("the reader got %d receipts about themselves", n)
				}
			})
		}
	}
}

// A read made while either side has it off is never announced by itself: not when the setting comes back on, and not by
// a second look at the same message. The first new read covers it, since a position means "up to here".
func TestReadReceipt_AReadMadeWhileOffStaysPrivateUntilTheNextOne(t *testing.T) {
	f := newReceiptFixture(t)
	m1 := f.send("m1")
	f.setting("bob", false)
	f.read("bob", m1)
	f.setting("bob", true)
	f.read("bob", m1)
	f.read("bob", "")
	f.want("announced after turning it on", f.announced())
	f.want("read after turning it on", f.blue())

	m2 := f.send("m2")
	f.read("bob", m2)
	f.want("announced after a new read", f.announced(), m2)
	f.want("read after a new read", f.blue(), m1, m2)
}

func TestReadReceipt_TurningItOffKeepsWhatWasShownAndAddsNothing(t *testing.T) {
	for _, who := range []string{"alice", "bob"} {
		t.Run(who, func(t *testing.T) {
			f := newReceiptFixture(t)
			m1 := f.send("m1")
			f.read("bob", m1)
			f.setting(who, false)
			f.read("bob", f.send("m2"))
			f.want("announced", f.announced(), m1)
			f.want("read", f.blue(), m1)
		})
	}
}

// A repeat, an older message and a message of another conversation move nothing and tell nobody.
func TestReadReceipt_StaysQuietWhenNothingMoved(t *testing.T) {
	f := newReceiptFixture(t)
	m1, m2 := f.send("m1"), f.send("m2")
	f.DMChannel("c2", "alice", f.User("carol"))
	foreign := f.DMMessage(dbtest.DMMessageSeed{DMChannelID: "c2", UserID: "alice", Content: dbtest.Ptr("x")})

	f.read("bob", m2)
	for _, again := range []string{m2, m1, "", foreign, "gone"} {
		f.read("bob", again)
	}
	f.want("announced", f.announced(), m2)
	f.want("read", f.blue(), m1, m2)
}

func TestReadReceipt_AStrangerCanNeitherSendNorCauseOne(t *testing.T) {
	f := newReceiptFixture(t)
	f.User("mallory")
	m1 := f.send("m1")
	if _, err := f.svc.MarkRead(f.ctx, "mallory", "c1", m1); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("err = %v, want ErrForbidden", err)
	}
	f.want("announced", f.announced())
	f.want("read", f.blue())
}

func TestReadReceipt_ADMWithOneselfHasNobodyToTell(t *testing.T) {
	f := newReceiptFixture(t)
	f.DMChannel("notes", "alice", "alice")
	note := f.DMMessage(dbtest.DMMessageSeed{DMChannelID: "notes", UserID: "alice", Content: dbtest.Ptr("x")})
	if _, err := f.svc.MarkRead(f.ctx, "alice", "notes", note); err != nil {
		t.Fatal(err)
	}
	if n := len(f.hub.eventsFor("alice", ws.OpDMReadReceipt)); n != 0 {
		t.Errorf("%d receipts, want none", n)
	}
	if err := f.svc.MarkDelivered(f.ctx, "alice", "notes", note); err != nil {
		t.Fatal(err)
	}
	list, err := f.svc.ListChannels(f.ctx, "alice")
	if err != nil {
		t.Fatal(err)
	}
	for _, channel := range list {
		if channel.PeerDelivered != nil || channel.PeerRead != nil {
			t.Errorf("%s carries marks", channel.ID)
		}
	}
}

func TestReadReceipt_TheChangeFeedCarriesItToo(t *testing.T) {
	f := newReceiptFixture(t)
	text := "hello"
	msg := &models.DMMessage{DMChannelID: "c1", UserID: "alice", Content: &text}
	if err := f.svc.dmRepo.CreateMessage(f.ctx, msg); err != nil {
		t.Fatal(err)
	}
	f.read("bob", msg.ID)
	for reader, want := range map[string]string{"alice": `"read":true`, "bob": ""} {
		changes, err := f.svc.GetMessageChanges(f.ctx, reader, "c1", 0, 50, true)
		if err != nil || changes.Created == nil || len(*changes.Created) != 1 {
			t.Fatalf("changes for %s: %+v, %v", reader, changes, err)
		}
		raw, err := json.Marshal((*changes.Created)[0])
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Contains(string(raw), `"read":`); got != (want != "") || !strings.Contains(string(raw), want) {
			t.Errorf("%s gets %s, want %q", reader, raw, want)
		}
	}
}

// An app that was not connected missed the events; the list it reads on connecting says how far things are.
func TestReadReceipt_TheListSaysHowFarTheOtherSideIs(t *testing.T) {
	f := newReceiptFixture(t)
	m1, m2, m3 := f.send("m1"), f.send("m2"), f.send("m3")
	marks := func(user string) (delivered, read string) {
		t.Helper()
		list, err := f.svc.ListChannels(f.ctx, user)
		if err != nil || len(list) != 1 {
			t.Fatalf("%s's list: %+v, %v", user, list, err)
		}
		if mark := list[0].PeerDelivered; mark != nil {
			delivered = mark.MessageID
		}
		if mark := list[0].PeerRead; mark != nil {
			if mark.CreatedAt.IsZero() {
				t.Error("the read mark has no time")
			}
			read = mark.MessageID
		}
		return delivered, read
	}

	if delivered, read := marks("alice"); delivered != "" || read != "" {
		t.Fatalf("before anything: %q, %q", delivered, read)
	}
	if err := f.svc.MarkDelivered(f.ctx, "bob", "c1", m2); err != nil {
		t.Fatal(err)
	}
	f.read("bob", m1)
	if delivered, read := marks("alice"); delivered != m2 || read != m1 {
		t.Errorf("alice sees delivered %q, read %q; want %q, %q", delivered, read, m2, m1)
	}
	if delivered, read := marks("bob"); delivered != "" || read != "" {
		t.Errorf("bob is shown his own position as the other side's: %q, %q", delivered, read)
	}

	f.setting("bob", false)
	f.read("bob", m3)
	if _, read := marks("alice"); read != m1 {
		t.Errorf("a read made with the setting off is in the list: %q", read)
	}

	// All three are of one second: only the server knows that m1 came before the deleted m2.
	if err := f.svc.DeleteMessage(f.ctx, "alice", m2); err != nil {
		t.Fatal(err)
	}
	if delivered, _ := marks("alice"); delivered != m1 {
		t.Errorf("after deleting %s the list names %q, want the newest one left before it", m2, delivered)
	}
}

// The private position and the shared one move together or not at all: a half-done read could never be announced again.
func TestReadReceipt_AFailedShareLeavesTheReadToBeRepeated(t *testing.T) {
	f := newReceiptFixture(t)
	m1 := f.send("m1")
	f.exec(`CREATE TRIGGER refuse BEFORE INSERT ON dm_read_receipts BEGIN SELECT RAISE(ABORT, 'refused'); END`)
	if _, err := f.svc.MarkRead(f.ctx, "bob", "c1", m1); err == nil {
		t.Fatal("the failed share was not reported")
	}
	f.exec(`DROP TRIGGER refuse`)
	f.read("bob", m1)
	f.want("announced", f.announced(), m1)
}

// Two devices of the reader, racing, while the sender's setting changes: nothing shown was read with the setting off,
// and the position ends where the reader is once a read is made with it on.
func TestReadReceipt_DevicesAndSettingChangesAtOnce(t *testing.T) {
	f := newReceiptFixture(t)
	var ids []string
	for range 12 {
		ids = append(ids, f.send(""))
	}
	var wg sync.WaitGroup
	for device := range 2 {
		wg.Go(func() {
			for i := device; i < len(ids); i += 2 {
				if _, err := f.svc.MarkRead(f.ctx, "bob", "c1", ids[i]); err != nil {
					t.Errorf("read %s: %v", ids[i], err)
				}
			}
		})
	}
	wg.Go(func() {
		for i := range 6 {
			on := i%2 == 1
			if _, err := f.svc.userRepo.UpdateProfile(f.ctx, "alice", &models.UpdateProfileRequest{ReadReceipts: &on}); err != nil {
				t.Errorf("setting: %v", err)
			}
		}
	})
	wg.Wait()

	newest := f.send("")
	f.read("bob", newest)
	seen := f.announced()
	if len(seen) == 0 || seen[len(seen)-1] != newest {
		t.Fatalf("announced %v, want it to end at %s", seen, newest)
	}
	sorted := slices.Clone(seen)
	slices.Sort(sorted)
	if len(slices.Compact(sorted)) != len(seen) {
		t.Errorf("a position was announced twice: %v", seen)
	}
	f.want("read", f.blue(), append(ids, newest)...)
}

// Nothing that goes to another person says how somebody has set it; the owner's own account does.
func TestReadReceipt_TheSettingIsToldToItsOwnerOnly(t *testing.T) {
	f := newReceiptFixture(t)
	f.User("carol")
	f.setting("bob", false)
	members := profileService(f.svc.userRepo, &testutil.MockEventPublisher{})
	profile, err := members.UpdateProfile(f.ctx, "bob", &models.UpdateProfileRequest{})
	if err != nil {
		t.Fatal(err)
	}
	opened, err := f.svc.GetOrCreateChannel(f.ctx, "alice", "bob")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.GetOrCreateChannel(f.ctx, "bob", "carol"); err != nil { // tells carol about bob
		t.Fatal(err)
	}
	sent, _, err := f.svc.SendMessage(f.ctx, "bob", "c1", &models.CreateDMMessageRequest{Content: "hi"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	created := f.hub.eventsFor("carol", ws.OpDMChannelCreate)
	if len(created) != 1 {
		t.Fatalf("carol got %d dm_channel_create events", len(created))
	}
	for what, body := range map[string]any{
		"member": profile, "opened DM": opened, "dm_channel_create": created[0].Data, "message": sent,
	} {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(strings.ToLower(string(raw)), "receipts") {
			t.Errorf("%s carries the setting: %s", what, raw)
		}
	}

	bob, err := f.svc.userRepo.GetByID(f.ctx, "bob")
	if err != nil {
		t.Fatal(err)
	}
	for on, want := range map[bool]string{false: `"read_receipts":false`, true: `"read_receipts":true`} {
		bob.ReadReceipts = on
		raw, err := json.Marshal(models.NewOwnUser(bob))
		if err != nil || !strings.Contains(string(raw), want) || !strings.Contains(string(raw), `"username":"user_bob"`) {
			t.Errorf("own account %s, %v; want %s", raw, err, want)
		}
	}
}
