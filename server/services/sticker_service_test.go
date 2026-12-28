package services

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io/fs"
	"math/rand/v2"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/akinalp/mqvi/config"
	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
)

// stickerFixture is the channel and DM of alice and bob with sticker packs, on a real database and a real upload folder.
type stickerFixture struct {
	*announceFixture
	stickers StickerService
	dir      string
	packs    map[string]string
}

func newStickerFixture(t *testing.T) *stickerFixture {
	t.Helper()
	f := &stickerFixture{announceFixture: newAnnounceFixture(t, func() {}), dir: t.TempDir(), packs: map[string]string{}}
	f.messages.urlSigner, f.dms.urlSigner = markingSigner{}, markingSigner{}
	f.pins = NewPinService(repository.NewSQLitePinRepo(f.DB), repository.NewSQLiteMessageRepo(f.DB), repository.NewSQLiteChannelRepo(f.DB), f.hub, f.perms, markingSigner{})
	pipeline := NewUploadPipeline(files.NewLocator(f.dir, ""), nil, nil, nil, config.AntivirusConfig{})
	f.stickers = NewStickerService(repository.NewSQLiteStickerRepo(f.DB, 1<<30), f.perms, pipeline, f.hub, markingSigner{})
	f.User("eve")
	for _, user := range []string{"alice", "bob", "eve"} {
		pack, err := f.stickers.CreatePack(t.Context(), user, user+"'s pack")
		if err != nil {
			t.Fatal(err)
		}
		f.packs[user] = pack.ID
	}
	return f
}

// picture is a different PNG for every n.
func picture(t *testing.T, n, edge int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, edge, edge))
	img.Set(n%edge, n/edge%edge, color.NRGBA{R: 200, A: 255})
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func (f *stickerFixture) upload(t *testing.T, user string, n int) *models.Sticker {
	t.Helper()
	sticker, err := f.stickers.Upload(t.Context(), user, f.packs[user], bytes.NewReader(picture(t, n, 32)))
	if err != nil {
		t.Fatal(err)
	}
	return sticker
}

func (f *stickerFixture) stored(t *testing.T) int {
	t.Helper()
	n := 0
	err := filepath.WalkDir(filepath.Join(f.dir, string(files.KindSticker)), func(_ string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			n++
		}
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return n
}

// checkLedger: what each user is charged is the sum of what they keep.
func (f *stickerFixture) checkLedger(t *testing.T) {
	t.Helper()
	wrong := f.count(t, `
		SELECT count(*) FROM users u WHERE
		  (SELECT coalesce(sum(bytes_used), 0) FROM user_storage s WHERE s.user_id = u.id) <>
		  (SELECT coalesce(sum(f.file_size), 0) FROM sticker_pack_items i JOIN sticker_files f ON f.id = i.sticker_id WHERE i.user_id = u.id)`)
	if wrong != 0 {
		t.Fatalf("%d users are charged something else than what they keep", wrong)
	}
}

func (f *stickerFixture) takeDown(t *testing.T, id string) {
	t.Helper()
	if _, err := f.DB.Exec(`UPDATE sticker_files SET removed_at = CURRENT_TIMESTAMP WHERE id = ?`, id); err != nil {
		t.Fatal(err)
	}
}

func wantCode(t *testing.T, err error, kind error, code string) {
	t.Helper()
	if !errors.Is(err, kind) || pkg.CodeOf(err) != code {
		t.Fatalf("got %v (code %q), want %v (code %q)", err, pkg.CodeOf(err), kind, code)
	}
}

func TestStickerUpload_StoresChargesAndTellsTheOwnersDevices(t *testing.T) {
	f := newStickerFixture(t)
	f.hub.sent = nil

	sticker := f.upload(t, "alice", 1)

	library, err := f.stickers.List(t.Context(), "alice")
	if err != nil {
		t.Fatal(err)
	}
	if len(library.Packs) != 1 || !slices.Equal(library.Packs[0].Stickers, []models.Sticker{*sticker}) {
		t.Fatalf("library %+v, uploaded %+v", library, sticker)
	}
	if sticker.Width != 32 || sticker.Height != 32 || sticker.Animated || !strings.HasSuffix(strings.Split(sticker.FileURL, "?")[0], ".png") {
		t.Fatalf("sticker %+v", sticker)
	}
	if f.stored(t) != 1 {
		t.Fatalf("%d files on disk", f.stored(t))
	}
	f.checkLedger(t)
	if got := f.count(t, `SELECT bytes_used FROM user_storage WHERE user_id = 'alice'`); got != int64(len(picture(t, 1, 32))) {
		t.Fatalf("charged %d", got)
	}
	if len(f.hub.sent) != 1 || f.hub.sent[0].userID != "alice" || f.hub.sent[0].event.Op != ws.OpStickersChanged {
		t.Fatalf("events %+v", f.hub.sent)
	}
}

func TestStickerUpload_TheSamePictureIsStoredOnceAndChargedToEachKeeper(t *testing.T) {
	f := newStickerFixture(t)
	var wg sync.WaitGroup
	for _, user := range []string{"alice", "bob", "eve"} {
		wg.Go(func() {
			if _, err := f.stickers.Upload(context.Background(), user, f.packs[user], bytes.NewReader(picture(t, 7, 32))); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	again := f.upload(t, "alice", 7)

	if files, rows := f.stored(t), f.count(t, `SELECT count(*) FROM sticker_files`); files != 1 || rows != 1 {
		t.Fatalf("%d files, %d rows", files, rows)
	}
	if n := f.count(t, `SELECT count(*) FROM sticker_pack_items WHERE sticker_id = ?`, again.ID); n != 3 {
		t.Fatalf("kept %d times", n)
	}
	f.checkLedger(t)
}

func TestStickerUpload_RefusesWhatIsNotAnAllowedPicture(t *testing.T) {
	f := newStickerFixture(t)
	noisy := image.NewNRGBA(image.Rect(0, 0, 512, 512))
	for i := range noisy.Pix {
		noisy.Pix[i] = byte(rand.IntN(256))
	}
	var heavy bytes.Buffer
	if err := png.Encode(&heavy, noisy); err != nil {
		t.Fatal(err)
	}
	slow, err := os.ReadFile("../pkg/imageinfo/testdata/moving.gif")
	if err != nil {
		t.Fatal(err)
	}
	at := bytes.Index(slow, []byte{0x21, 0xF9, 0x04})
	slow[at+4], slow[at+5] = 0xFF, 0x7F
	tests := []struct {
		name, code string
		data       []byte
	}{
		{"a page", pkg.CodeStickerInvalidImage, []byte("<html></html>")},
		{"nothing", pkg.CodeStickerInvalidImage, nil},
		{"wider than allowed", pkg.CodeStickerDimensions, picture(t, 1, 513)},
		{"a tracking pixel", pkg.CodeStickerDimensions, picture(t, 0, 1)},
		{"a heavy still picture", pkg.CodeStickerTooLarge, heavy.Bytes()},
		{"more than any sticker", pkg.CodeStickerTooLarge, make([]byte, models.MaxAnimatedStickerBytes+1)},
		{"a long animation", pkg.CodeStickerTooLong, slow},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := f.stickers.Upload(t.Context(), "alice", f.packs["alice"], bytes.NewReader(tt.data))
			wantCode(t, err, pkg.ErrBadRequest, tt.code)
		})
	}
	if f.stored(t) != 0 {
		t.Fatal("a refused picture is on disk")
	}
}

func TestStickerUpload_LeavesNothingBehindWhenItCannotBeKept(t *testing.T) {
	f := newStickerFixture(t)
	if _, err := f.DB.Exec(`INSERT INTO user_storage (user_id, bytes_used, quota_bytes, updated_at) VALUES ('alice', 0, 10, '')`); err != nil {
		t.Fatal(err)
	}

	_, err := f.stickers.Upload(t.Context(), "alice", f.packs["alice"], bytes.NewReader(picture(t, 1, 32)))

	if !errors.Is(err, pkg.ErrQuotaExceeded) {
		t.Fatalf("got %v", err)
	}
	if f.stored(t) != 0 || f.count(t, `SELECT count(*) FROM sticker_files`) != 0 {
		t.Fatal("the refused sticker was left behind")
	}
	f.checkLedger(t)
}

func TestSticker_TakenDownCannotComeBack(t *testing.T) {
	f := newStickerFixture(t)
	sticker := f.upload(t, "alice", 1)
	sent := f.sendInDM(t, "alice", sticker.ID)
	f.takeDown(t, sticker.ID)

	_, err := f.stickers.Upload(t.Context(), "bob", f.packs["bob"], bytes.NewReader(picture(t, 1, 32)))
	wantCode(t, err, pkg.ErrForbidden, pkg.CodeStickerRemoved)
	_, err = f.stickers.SaveFromMessage(t.Context(), "bob", f.packs["bob"], models.StickerSource{Kind: "dm", MessageID: sent.ID})
	wantCode(t, err, pkg.ErrForbidden, pkg.CodeStickerRemoved)
	_, _, err = f.dms.SendMessage(t.Context(), "alice", f.dm, &models.CreateDMMessageRequest{StickerID: sticker.ID}, nil)
	wantCode(t, err, pkg.ErrBadRequest, pkg.CodeStickerUnavailable)

	page, err := f.dms.GetMessages(t.Context(), "bob", f.dm, "", 50)
	if err != nil {
		t.Fatal(err)
	}
	if got := page.Messages[0].Sticker; got == nil || !got.Removed || got.FileURL != "" {
		t.Fatalf("the message shows %+v", got)
	}
}

// Users who only took it out of their packs can bring it back.
func TestSticker_RemovedByItsOwnerCanBeUploadedAgain(t *testing.T) {
	f := newStickerFixture(t)
	first := f.upload(t, "alice", 1)
	if err := f.stickers.RemoveSticker(t.Context(), "alice", f.packs["alice"], first.ID); err != nil {
		t.Fatal(err)
	}
	f.checkLedger(t)

	if again := f.upload(t, "alice", 1); again.ID != first.ID {
		t.Fatalf("stored a second time: %+v", again)
	}
	f.checkLedger(t)
}

// Nobody reads or changes another user's packs; the answer is the one for a pack that does not exist.
func TestStickerPacks_AreTheirOwnersOnly(t *testing.T) {
	f := newStickerFixture(t)
	hers := f.upload(t, "alice", 1)
	his := f.upload(t, "bob", 2)
	alice, bob := f.packs["alice"], f.packs["bob"]
	before, err := f.stickers.List(t.Context(), "alice")
	if err != nil {
		t.Fatal(err)
	}
	tests := map[string]func(ctx context.Context) error{
		"rename": func(ctx context.Context) error { return f.stickers.RenamePack(ctx, "bob", alice, "mine") },
		"delete": func(ctx context.Context) error { return f.stickers.DeletePack(ctx, "bob", alice) },
		"upload": func(ctx context.Context) error {
			_, err := f.stickers.Upload(ctx, "bob", alice, bytes.NewReader(picture(t, 3, 32)))
			return err
		},
		"remove":    func(ctx context.Context) error { return f.stickers.RemoveSticker(ctx, "bob", alice, hers.ID) },
		"order":     func(ctx context.Context) error { return f.stickers.OrderStickers(ctx, "bob", alice, []string{hers.ID}) },
		"move out":  func(ctx context.Context) error { return f.stickers.MoveSticker(ctx, "bob", alice, bob, hers.ID) },
		"move into": func(ctx context.Context) error { return f.stickers.MoveSticker(ctx, "bob", bob, alice, his.ID) },
		"save into": func(ctx context.Context) error {
			sent := f.sendInDM(t, "alice", hers.ID)
			_, err := f.stickers.SaveFromMessage(ctx, "bob", alice, models.StickerSource{Kind: "dm", MessageID: sent.ID})
			return err
		},
	}
	for name, act := range tests {
		t.Run(name, func(t *testing.T) {
			if err := act(t.Context()); !errors.Is(err, pkg.ErrNotFound) {
				t.Fatalf("got %v", err)
			}
		})
	}
	after, err := f.stickers.List(t.Context(), "alice")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(before.Packs, after.Packs) {
		t.Fatalf("alice's packs changed: %+v", after.Packs)
	}
	f.checkLedger(t)
}

func TestStickerPacks_StopExactlyAtTheirLimits(t *testing.T) {
	f := newStickerFixture(t)
	fill := func(pack string, from, n int) {
		for i := from; i < from+n; i++ {
			id := fmt.Sprintf("seed%d", i)
			if _, err := f.DB.Exec(`INSERT INTO sticker_files (id, sha256, file_url, file_size, mime_type, width, height) VALUES (?1, ?1, ?1, 1, 'image/png', 16, 16)`, id); err != nil {
				t.Fatal(err)
			}
			if _, err := repository.NewSQLiteStickerRepo(f.DB, 1<<30).Keep(t.Context(), "alice", pack, id); err != nil {
				t.Fatal(err)
			}
		}
	}
	fill(f.packs["alice"], 0, models.MaxStickersPerPack-1)

	var wg sync.WaitGroup
	var mu sync.Mutex
	var kept, refused int
	for n := range 6 {
		wg.Go(func() {
			_, err := f.stickers.Upload(context.Background(), "alice", f.packs["alice"], bytes.NewReader(picture(t, n, 32)))
			mu.Lock()
			defer mu.Unlock()
			if err == nil {
				kept++
			} else if pkg.CodeOf(err) == pkg.CodeStickerPackFull {
				refused++
			} else {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if kept != 1 || refused != 5 || f.stored(t) != 1 {
		t.Fatalf("kept %d, refused %d, %d files", kept, refused, f.stored(t))
	}

	var last string
	for i := 1; i < models.MaxStickerPacks; i++ {
		pack, err := f.stickers.CreatePack(t.Context(), "alice", "more")
		if err != nil {
			t.Fatal(err)
		}
		if i*models.MaxStickersPerPack < models.MaxStickersPerUser {
			fill(pack.ID, i*models.MaxStickersPerPack, models.MaxStickersPerPack)
		}
		last = pack.ID
	}
	_, err := f.stickers.CreatePack(t.Context(), "alice", "one too many")
	wantCode(t, err, pkg.ErrBadRequest, pkg.CodeStickerPackLimit)
	_, err = f.stickers.Upload(t.Context(), "alice", last, bytes.NewReader(picture(t, 99, 32)))
	wantCode(t, err, pkg.ErrBadRequest, pkg.CodeStickerLimit)
	f.checkLedger(t)
}

func TestStickerPacks_KeepTheOrderTheyAreGiven(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	pack := f.packs["alice"]
	a, b, c := f.upload(t, "alice", 1).ID, f.upload(t, "alice", 2).ID, f.upload(t, "alice", 3).ID
	second, err := f.stickers.CreatePack(ctx, "alice", " second ")
	if err != nil {
		t.Fatal(err)
	}
	if second.Name != "second" {
		t.Fatalf("name %q", second.Name)
	}
	if err := f.stickers.OrderStickers(ctx, "alice", pack, []string{c, a, b}); err != nil {
		t.Fatal(err)
	}
	if err := f.stickers.OrderPacks(ctx, "alice", []string{second.ID, pack}); err != nil {
		t.Fatal(err)
	}
	for _, stale := range [][]string{{c, a}, {c, a, a}, {c, a, b, "x"}, {}} {
		if err := f.stickers.OrderStickers(ctx, "alice", pack, stale); !errors.Is(err, pkg.ErrConflict) {
			t.Fatalf("order %v: %v", stale, err)
		}
	}
	if err := f.stickers.OrderPacks(ctx, "alice", []string{pack}); !errors.Is(err, pkg.ErrConflict) {
		t.Fatalf("pack order: %v", err)
	}
	if err := f.stickers.MoveSticker(ctx, "alice", pack, second.ID, a); err != nil {
		t.Fatal(err)
	}

	library, err := f.stickers.List(ctx, "alice")
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, p := range library.Packs {
		got = append(got, p.ID)
		for _, s := range p.Stickers {
			got = append(got, s.ID)
		}
	}
	if want := []string{second.ID, a, pack, c, b}; !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	f.checkLedger(t)
}

// The charge follows what is kept through any order of changes.
func TestStickerPacks_ChargeWhatIsKept(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	rng := rand.New(rand.NewPCG(3, 4))
	for range 150 {
		user := []string{"alice", "bob"}[rng.IntN(2)]
		library, err := f.stickers.List(ctx, user)
		if err != nil {
			t.Fatal(err)
		}
		if len(library.Packs) == 0 || (rng.IntN(8) == 0 && len(library.Packs) < 4) {
			_, err = f.stickers.CreatePack(ctx, user, "pack")
		} else {
			from, to := library.Packs[rng.IntN(len(library.Packs))], library.Packs[rng.IntN(len(library.Packs))]
			switch op := rng.IntN(10); {
			case op < 6 || len(from.Stickers) == 0:
				_, err = f.stickers.Upload(ctx, user, from.ID, bytes.NewReader(picture(t, rng.IntN(12), 32)))
			case op < 7:
				err = f.stickers.DeletePack(ctx, user, from.ID)
			case op < 8:
				err = f.stickers.RemoveSticker(ctx, user, from.ID, from.Stickers[0].ID)
			default:
				err = f.stickers.MoveSticker(ctx, user, from.ID, to.ID, from.Stickers[0].ID)
			}
		}
		if err != nil {
			t.Fatal(err)
		}
		f.checkLedger(t)
	}
}

func (f *stickerFixture) sendInDM(t *testing.T, user, sticker string) *models.DMMessage {
	t.Helper()
	msg, _, err := f.dms.SendMessage(t.Context(), user, f.dm, &models.CreateDMMessageRequest{StickerID: sticker}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return msg
}

func (f *stickerFixture) sendInChannel(t *testing.T, user, sticker string) *models.Message {
	t.Helper()
	msg, _, err := f.messages.Create(t.Context(), f.channel, user, &models.CreateMessageRequest{StickerID: sticker}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return msg
}

func TestStickerMessage_IsTheSameInEveryAnswer(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	s := f.upload(t, "alice", 1)
	want := models.MessageSticker{ID: s.ID, FileURL: s.FileURL, Width: 32, Height: 32}
	if strings.Count(s.FileURL, "?sig") != 1 {
		t.Fatalf("picker address %q", s.FileURL)
	}
	check := func(where string, content *string, got *models.MessageSticker) {
		t.Helper()
		if got == nil || *got != want || content == nil || *content != models.StickerText {
			t.Fatalf("%s: sticker %+v, content %v, want %+v", where, got, content, want)
		}
	}

	f.hub.sent = nil
	sent := f.sendInChannel(t, "alice", s.ID)
	check("channel answer", sent.Content, sent.Sticker)
	created := f.hub.sent[0].event.Data.(*models.Message)
	check("channel event", created.Content, created.Sticker)
	reply, _, err := f.messages.Create(ctx, f.channel, "bob", &models.CreateMessageRequest{Content: "nice", ReplyToID: &sent.ID}, nil)
	if err != nil {
		t.Fatal(err)
	}
	page, err := f.messages.GetByChannelID(ctx, f.channel, "bob", "", 50)
	if err != nil {
		t.Fatal(err)
	}
	check("channel page", page.Messages[0].Content, page.Messages[0].Sticker)
	if !reply.ReferencedMessage.Sticker || !page.Messages[1].ReferencedMessage.Sticker || page.Messages[1].Sticker != nil {
		t.Fatalf("channel quote: %+v, %+v", reply.ReferencedMessage, page.Messages[1])
	}
	changes, err := f.messages.GetChanges(ctx, f.channel, "bob", 0, 50, true)
	if err != nil {
		t.Fatal(err)
	}
	check("channel changes", (*changes.Created)[0].Content, (*changes.Created)[0].Sticker)
	pin, err := f.pins.Pin(ctx, f.server, sent.ID, f.channel, "alice")
	if err != nil {
		t.Fatal(err)
	}
	check("pin answer", pin.Message.Content, pin.Message.Sticker)
	pins, err := f.pins.GetPinnedMessages(ctx, "bob", f.channel)
	if err != nil {
		t.Fatal(err)
	}
	check("pin list", pins[0].Message.Content, pins[0].Message.Sticker)

	f.hub.sent = nil
	dm := f.sendInDM(t, "alice", s.ID)
	check("dm answer", dm.Content, dm.Sticker)
	dmCreated := f.hub.sent[0].event.Data.(*models.DMMessage)
	check("dm event", dmCreated.Content, dmCreated.Sticker)
	dmReply, _, err := f.dms.SendMessage(ctx, "bob", f.dm, &models.CreateDMMessageRequest{Content: "nice", ReplyToID: &dm.ID}, nil)
	if err != nil {
		t.Fatal(err)
	}
	dmPage, err := f.dms.GetMessages(ctx, "bob", f.dm, "", 50)
	if err != nil {
		t.Fatal(err)
	}
	check("dm page", dmPage.Messages[0].Content, dmPage.Messages[0].Sticker)
	if !dmReply.ReferencedMessage.Sticker || !dmPage.Messages[1].ReferencedMessage.Sticker || dmPage.Messages[1].Sticker != nil {
		t.Fatalf("dm quote: %+v, %+v", dmReply.ReferencedMessage, dmPage.Messages[1])
	}
	dmChanges, err := f.dms.GetMessageChanges(ctx, "bob", f.dm, 0, 50, true)
	if err != nil {
		t.Fatal(err)
	}
	check("dm changes", (*dmChanges.Created)[0].Content, (*dmChanges.Created)[0].Sticker)
	f.sendInDM(t, "alice", s.ID)
	list, err := repository.NewSQLiteDMRepo(f.DB).ListChannels(ctx, "bob")
	if err != nil {
		t.Fatal(err)
	}
	if last := list[0].LastMessage; !last.Sticker || last.Kind != "text" || last.Content != models.StickerText {
		t.Fatalf("dm list: %+v", last)
	}
}

func TestStickerMessage_NeedsAStickerTheSenderKeeps(t *testing.T) {
	f := newStickerFixture(t)
	hers := f.upload(t, "alice", 1)
	for name, id := range map[string]string{"someone else's": hers.ID, "unknown": "nope"} {
		t.Run(name, func(t *testing.T) {
			_, _, err := f.messages.Create(t.Context(), f.channel, "bob", &models.CreateMessageRequest{StickerID: id}, nil)
			wantCode(t, err, pkg.ErrBadRequest, pkg.CodeStickerUnavailable)
			_, _, err = f.dms.SendMessage(t.Context(), "bob", f.dm, &models.CreateDMMessageRequest{StickerID: id}, nil)
			wantCode(t, err, pkg.ErrBadRequest, pkg.CodeStickerUnavailable)
		})
	}
	if n := f.count(t, `SELECT (SELECT count(*) FROM messages) + (SELECT count(*) FROM dm_messages) + (SELECT count(*) FROM sticker_recents)`); n != 0 {
		t.Fatalf("a refused send left %d rows", n)
	}
}

func TestStickerMessage_CarriesNothingElse(t *testing.T) {
	cipher, device := "x", "d"
	for name, req := range map[string]models.CreateDMMessageRequest{
		"text":       {StickerID: "s", Content: "hi"},
		"files":      {StickerID: "s", HasFiles: true},
		"encryption": {StickerID: "s", EncryptionVersion: 1, Ciphertext: &cipher, SenderDeviceID: &device},
		"a long id":  {StickerID: strings.Repeat("s", 65)},
	} {
		channel := models.CreateMessageRequest{StickerID: req.StickerID, Content: req.Content, HasFiles: req.HasFiles,
			EncryptionVersion: req.EncryptionVersion, Ciphertext: req.Ciphertext, SenderDeviceID: req.SenderDeviceID}
		if req.Validate() == nil || channel.Validate() == nil {
			t.Errorf("a sticker with %s was accepted", name)
		}
	}
}

// The answer to the first send was lost and the sticker left the pack meanwhile: the retry still finds the message.
func TestStickerMessage_RetryAfterTheStickerIsGoneAnswersTheStoredOne(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	s := f.upload(t, "alice", 1)
	channelReq := models.CreateMessageRequest{StickerID: s.ID, ClientNonce: "nonce-0001"}
	dmReq := models.CreateDMMessageRequest{StickerID: s.ID, ClientNonce: "nonce-0002"}
	first, _, err := f.messages.Create(ctx, f.channel, "alice", &channelReq, nil)
	if err != nil {
		t.Fatal(err)
	}
	firstDM, _, err := f.dms.SendMessage(ctx, "alice", f.dm, &dmReq, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.stickers.DeletePack(ctx, "alice", f.packs["alice"]); err != nil {
		t.Fatal(err)
	}

	again, repeat, err := f.messages.Create(ctx, f.channel, "alice", &models.CreateMessageRequest{StickerID: s.ID, ClientNonce: "nonce-0001"}, nil)
	if err != nil || !repeat || again.ID != first.ID || again.Sticker == nil {
		t.Fatalf("channel retry: %+v, %v, %v", again, repeat, err)
	}
	againDM, repeat, err := f.dms.SendMessage(ctx, "alice", f.dm, &models.CreateDMMessageRequest{StickerID: s.ID, ClientNonce: "nonce-0002"}, nil)
	if err != nil || !repeat || againDM.ID != firstDM.ID || againDM.Sticker == nil {
		t.Fatalf("dm retry: %+v, %v, %v", againDM, repeat, err)
	}
}

func TestStickerMessage_CannotBeEditedOrFoundBySearch(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	s := f.upload(t, "alice", 1)
	sent, dm := f.sendInChannel(t, "alice", s.ID), f.sendInDM(t, "alice", s.ID)
	if _, _, err := f.messages.Create(ctx, f.channel, "alice", &models.CreateMessageRequest{Content: "my sticker words"}, nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err := f.dms.SendMessage(ctx, "alice", f.dm, &models.CreateDMMessageRequest{Content: "my sticker words"}, nil); err != nil {
		t.Fatal(err)
	}

	if _, err := f.messages.Update(ctx, f.server, sent.ID, "alice", &models.UpdateMessageRequest{Content: "text"}); !errors.Is(err, pkg.ErrBadRequest) {
		t.Fatalf("channel edit: %v", err)
	}
	if _, err := f.dms.EditMessage(ctx, "alice", dm.ID, &models.UpdateDMMessageRequest{Content: "text"}); !errors.Is(err, pkg.ErrBadRequest) {
		t.Fatalf("dm edit: %v", err)
	}
	found, err := repository.NewSQLiteSearchRepo(f.DB).Search(ctx, "sticker", f.server, []string{f.channel}, 25, 0)
	if err != nil || found.TotalCount != 1 || len(found.Messages) != 1 || found.Messages[0].ID == sent.ID {
		t.Fatalf("channel search: %+v, %v", found, err)
	}
	inDM, total, err := repository.NewSQLiteDMRepo(f.DB).SearchMessages(ctx, f.dm, "sticker", 25, 0)
	if err != nil || total != 1 || len(inDM) != 1 || inDM[0].ID == dm.ID {
		t.Fatalf("dm search: %d %+v, %v", total, inDM, err)
	}
}

func TestStickerSave_TakesOnlyWhatTheUserReceived(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	s := f.upload(t, "alice", 1)
	inChannel, inDM := f.sendInChannel(t, "alice", s.ID), f.sendInDM(t, "alice", s.ID)
	text := f.dmMessage()
	source := func(kind, id string) models.StickerSource { return models.StickerSource{Kind: kind, MessageID: id} }

	f.perms.ResolveChannelPermissionsFn = func(_ context.Context, user, _ string) (models.Permission, error) {
		if user == "eve" {
			return models.PermViewChannel, nil
		}
		return readAndSend, nil
	}
	refused := map[string]struct {
		user   string
		source models.StickerSource
	}{
		"dm of other people":            {"eve", source("dm", inDM.ID)},
		"channel that cannot be read":   {"eve", source("channel", inChannel.ID)},
		"message without a sticker":     {"bob", source("dm", text)},
		"no such message":               {"bob", source("channel", "nope")},
		"message of another kind":       {"bob", source("group", inDM.ID)},
		"channel message given as a dm": {"bob", source("dm", inChannel.ID)},
	}
	for name, tt := range refused {
		t.Run(name, func(t *testing.T) {
			_, err := f.stickers.SaveFromMessage(ctx, tt.user, f.packs[tt.user], tt.source)
			if !errors.Is(err, pkg.ErrNotFound) || !strings.Contains(err.Error(), "sticker not found") {
				t.Fatalf("got %v", err)
			}
		})
	}

	// Still in the messages after alice let it go, and kept once however often bob saves it.
	if err := f.stickers.DeletePack(ctx, "alice", f.packs["alice"]); err != nil {
		t.Fatal(err)
	}
	for _, from := range []models.StickerSource{source("channel", inChannel.ID), source("dm", inDM.ID)} {
		saved, err := f.stickers.SaveFromMessage(ctx, "bob", f.packs["bob"], from)
		if err != nil || *saved != *s {
			t.Fatalf("saved %+v, %v", saved, err)
		}
	}
	if n := f.count(t, `SELECT count(*) FROM sticker_pack_items WHERE user_id = 'bob'`); n != 1 {
		t.Fatalf("kept %d times", n)
	}
	f.checkLedger(t)
	f.sendInDM(t, "bob", s.ID)
}

func TestStickerRecents_LastUsedFirstAndOnlyWhatIsKept(t *testing.T) {
	f := newStickerFixture(t)
	var ids []string
	for n := range models.MaxRecentStickers + 2 {
		ids = append(ids, f.upload(t, "alice", n).ID)
		f.sendInDM(t, "alice", ids[n])
	}
	f.sendInChannel(t, "alice", ids[5])
	last := len(ids) - 1
	if err := f.stickers.RemoveSticker(t.Context(), "alice", f.packs["alice"], ids[last]); err != nil {
		t.Fatal(err)
	}

	library, err := f.stickers.List(t.Context(), "alice")
	if err != nil {
		t.Fatal(err)
	}
	if got := library.Recent; len(got) != models.MaxRecentStickers-1 || got[0] != ids[5] || got[1] != ids[last-1] || slices.Contains(got, ids[0]) {
		t.Fatalf("recent %v", got)
	}
}

func TestStickerSweep_DropsOnlyWhatNobodyUses(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	unused, kept, inChannel, inDM, inGroup, blocked := f.upload(t, "alice", 1), f.upload(t, "bob", 2), f.upload(t, "alice", 3), f.upload(t, "alice", 4), f.upload(t, "alice", 5), f.upload(t, "alice", 6)
	f.sendInChannel(t, "alice", inChannel.ID)
	f.sendInDM(t, "alice", inDM.ID)
	f.takeDown(t, blocked.ID)
	err := database.WithTx(ctx, f.DB, func(tx *sql.Tx) error {
		for _, q := range []string{
			`INSERT INTO group_dms (id, name, owner_id) VALUES ('g', 'g', 'alice')`,
			`INSERT INTO group_dm_members (id, group_id, user_id) VALUES ('gm', 'g', 'alice')`,
			`INSERT INTO group_dm_messages (group_id, seq, user_id, content, sticker_id) VALUES ('g', 99, 'alice', 'Sticker', '` + inGroup.ID + `')`,
		} {
			if _, err := tx.ExecContext(ctx, q); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.stickers.DeletePack(ctx, "alice", f.packs["alice"]); err != nil {
		t.Fatal(err)
	}
	svc := &cleanupService{db: f.DB, stickers: repository.NewSQLiteStickerRepo(f.DB, 0), uploadDir: f.dir}

	var young runStats
	svc.dropUnusedStickers(ctx, &young)
	if young.stickersDropped != 0 {
		t.Fatal("dropped a sticker stored a moment ago")
	}
	if _, err := f.DB.Exec(`UPDATE sticker_files SET created_at = '2020-01-01 00:00:00'`); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-48 * time.Hour)
	err = filepath.WalkDir(f.dir, func(path string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			return os.Chtimes(path, old, old)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	var st runStats
	svc.dropUnusedStickers(ctx, &st)
	svc.walkOrphans(ctx, &st)

	rows, err := f.DB.Query(`SELECT id FROM sticker_files`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var left []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		left = append(left, id)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	want := []string{kept.ID, inChannel.ID, inDM.ID, inGroup.ID, blocked.ID}
	slices.Sort(left)
	slices.Sort(want)
	if !slices.Equal(left, want) || slices.Contains(left, unused.ID) || st.stickersDropped != 1 {
		t.Fatalf("left %v, want %v", left, want)
	}
	// The unused one and the one taken down are off the disk.
	if f.stored(t) != 4 || st.orphansDeleted != 2 {
		t.Fatalf("%d files left, %d deleted", f.stored(t), st.orphansDeleted)
	}
}

func TestStickers_OfADeletedAccountStayForOthers(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	s := f.upload(t, "alice", 1)
	sent := f.sendInDM(t, "alice", s.ID)

	if _, err := repository.NewSQLiteUserRepo(f.DB).HardDeleteUser(ctx, "alice", false); err != nil {
		t.Fatal(err)
	}

	for _, q := range []string{
		`SELECT count(*) FROM sticker_packs WHERE user_id = 'alice'`,
		`SELECT count(*) FROM sticker_pack_items WHERE user_id = 'alice'`,
		`SELECT count(*) FROM sticker_recents WHERE user_id = 'alice'`,
		`SELECT count(*) FROM sticker_files WHERE uploaded_by = 'alice'`,
	} {
		if n := f.count(t, q); n != 0 {
			t.Errorf("%s: %d", q, n)
		}
	}
	saved, err := f.stickers.SaveFromMessage(ctx, "bob", f.packs["bob"], models.StickerSource{Kind: "dm", MessageID: sent.ID})
	if err != nil || saved.ID != s.ID {
		t.Fatalf("saved %+v, %v", saved, err)
	}
}
