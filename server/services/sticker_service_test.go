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
	"io"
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

// stickerFixture is the channel and DM of alice and bob, each with a sticker pack, on a real database and a real upload folder.
type stickerFixture struct {
	*announceFixture
	stickers plainStickers
	dir      string
	packs    map[string]string
}

// plainStickers leaves out the revisions, which most tests do not look at.
type plainStickers struct{ service StickerService }

func (p plainStickers) List(ctx context.Context, userID string) (*models.StickerLibrary, error) {
	return p.service.List(ctx, userID, 0)
}

func (p plainStickers) CreatePack(ctx context.Context, userID, name string) (*models.StickerPack, error) {
	change, err := p.service.CreatePack(ctx, userID, name)
	return change.Pack, err
}

func (p plainStickers) RenamePack(ctx context.Context, userID, packID, name string) error {
	_, err := p.service.RenamePack(ctx, userID, packID, name)
	return err
}

func (p plainStickers) DeletePack(ctx context.Context, userID, packID string) error {
	_, err := p.service.DeletePack(ctx, userID, packID)
	return err
}

func (p plainStickers) OrderPacks(ctx context.Context, userID string, packIDs []string) error {
	_, err := p.service.OrderPacks(ctx, userID, packIDs)
	return err
}

func (p plainStickers) Upload(ctx context.Context, userID, packID string, picture io.Reader) (*models.Sticker, error) {
	change, err := p.service.Upload(ctx, userID, packID, picture)
	return change.Sticker, err
}

func (p plainStickers) UploadToSend(ctx context.Context, userID string, picture io.Reader) (*models.Sticker, error) {
	return p.service.UploadToSend(ctx, userID, picture)
}

func (p plainStickers) SaveFromMessage(ctx context.Context, userID string, source models.StickerSource) (*models.Sticker, error) {
	change, err := p.service.SaveFromMessage(ctx, userID, source)
	return change.Sticker, err
}

func (p plainStickers) AddToPack(ctx context.Context, userID, packID string, ids ...string) error {
	_, err := p.service.AddToPack(ctx, userID, packID, ids)
	return err
}

func (p plainStickers) TakeFromPack(ctx context.Context, userID, packID string, ids ...string) error {
	_, err := p.service.TakeFromPack(ctx, userID, packID, ids)
	return err
}

func (p plainStickers) Unsave(ctx context.Context, userID string, ids ...string) error {
	_, err := p.service.Unsave(ctx, userID, ids)
	return err
}

func (p plainStickers) OrderStickers(ctx context.Context, userID, packID string, stickerIDs []string) error {
	_, err := p.service.OrderStickers(ctx, userID, packID, stickerIDs)
	return err
}

func stickerIDs(stickers []models.Sticker) []string {
	ids := []string{}
	for _, s := range stickers {
		ids = append(ids, s.ID)
	}
	return ids
}

func newStickerFixture(t *testing.T) *stickerFixture {
	t.Helper()
	f := &stickerFixture{announceFixture: newAnnounceFixture(t, func() {}), dir: t.TempDir(), packs: map[string]string{}}
	f.messages.urlSigner, f.dms.urlSigner = markingSigner{}, markingSigner{}
	f.pins = NewPinService(repository.NewSQLitePinRepo(f.DB), repository.NewSQLiteMessageRepo(f.DB), repository.NewSQLiteChannelRepo(f.DB), f.hub, f.perms, markingSigner{})
	pipeline := NewUploadPipeline(files.NewLocator(f.dir, ""), nil, nil, nil, config.AntivirusConfig{})
	f.stickers = plainStickers{NewStickerService(repository.NewSQLiteStickerRepo(f.DB, 1<<30), f.perms, pipeline, f.hub, markingSigner{})}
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

func (f *stickerFixture) toSend(t *testing.T, user string, n int) *models.Sticker {
	t.Helper()
	sticker, err := f.stickers.UploadToSend(t.Context(), user, bytes.NewReader(picture(t, n, 32)))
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

// checkLedger: what each user is charged is the sum of what they saved, once however many packs it is in.
func (f *stickerFixture) checkLedger(t *testing.T) {
	t.Helper()
	wrong := f.count(t, `
		SELECT count(*) FROM users u WHERE
		  (SELECT coalesce(sum(bytes_used), 0) FROM user_storage s WHERE s.user_id = u.id) <>
		  (SELECT coalesce(sum(f.file_size), 0) FROM sticker_saved s JOIN sticker_files f ON f.id = s.sticker_id WHERE s.user_id = u.id) +
		  (SELECT coalesce(sum(f.file_size), 0) FROM sticker_outgoing o JOIN sticker_files f ON f.id = o.sticker_id WHERE o.user_id = u.id)`)
	if wrong != 0 {
		t.Fatalf("%d users are charged something else than what they keep", wrong)
	}
}

// takeDown leaves only the block of a sticker, as a removal whose picture was deleted for good.
func (f *stickerFixture) takeDown(t *testing.T, id string) {
	t.Helper()
	if _, err := f.DB.Exec(`UPDATE sticker_files SET removed_at = CURRENT_TIMESTAMP, purged_at = CURRENT_TIMESTAMP WHERE id = ?`, id); err != nil {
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
	if !slices.Equal(library.Stickers, []models.Sticker{*sticker}) || len(library.Packs) != 1 || !slices.Equal(library.Packs[0].StickerIDs, []string{sticker.ID}) {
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
	if n := f.count(t, `SELECT count(*) FROM sticker_saved WHERE sticker_id = ?`, again.ID); n != 3 {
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
	_, err = f.stickers.SaveFromMessage(t.Context(), "bob", models.StickerSource{Kind: "dm", MessageID: sent.ID})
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

// Users who only deleted it can bring it back.
func TestSticker_RemovedByItsOwnerCanBeUploadedAgain(t *testing.T) {
	f := newStickerFixture(t)
	first := f.upload(t, "alice", 1)
	if err := f.stickers.Unsave(t.Context(), "alice", first.ID); err != nil {
		t.Fatal(err)
	}
	f.checkLedger(t)

	if again := f.upload(t, "alice", 1); again.ID != first.ID {
		t.Fatalf("stored a second time: %+v", again)
	}
	f.checkLedger(t)
}

// unread fails the test when a picture that is refused for another reason is read, and with it scanned and stored.
type unread struct{ t *testing.T }

func (u unread) Read([]byte) (int, error) {
	u.t.Error("the picture was read")
	return 0, io.EOF
}

// Nobody reads or changes another user's packs; the answer is the one for a pack that does not exist.
func TestStickerPacks_AreTheirOwnersOnly(t *testing.T) {
	f := newStickerFixture(t)
	hers := f.upload(t, "alice", 1)
	his := f.upload(t, "bob", 2)
	alice := f.packs["alice"]
	before, err := f.stickers.List(t.Context(), "alice")
	if err != nil {
		t.Fatal(err)
	}
	tests := map[string]func(ctx context.Context) error{
		"rename": func(ctx context.Context) error { return f.stickers.RenamePack(ctx, "bob", alice, "mine") },
		"delete": func(ctx context.Context) error { return f.stickers.DeletePack(ctx, "bob", alice) },
		"upload": func(ctx context.Context) error {
			_, err := f.stickers.Upload(ctx, "bob", alice, unread{t})
			return err
		},
		"add":   func(ctx context.Context) error { return f.stickers.AddToPack(ctx, "bob", alice, his.ID) },
		"take":  func(ctx context.Context) error { return f.stickers.TakeFromPack(ctx, "bob", alice, hers.ID) },
		"order": func(ctx context.Context) error { return f.stickers.OrderStickers(ctx, "bob", alice, []string{hers.ID}) },
	}
	for name, act := range tests {
		t.Run(name, func(t *testing.T) {
			if err := act(t.Context()); !errors.Is(err, pkg.ErrNotFound) {
				t.Fatalf("got %v", err)
			}
		})
	}
	// What bob names and does not have is passed over: hers goes into no pack of his, and stays hers.
	if err := f.stickers.AddToPack(t.Context(), "bob", f.packs["bob"], hers.ID, "nope"); err != nil {
		t.Fatal(err)
	}
	if err := f.stickers.Unsave(t.Context(), "bob", hers.ID, "nope"); err != nil {
		t.Fatal(err)
	}
	if theirs, err := f.stickers.List(t.Context(), "bob"); err != nil || !slices.Equal(theirs.Packs[0].StickerIDs, []string{his.ID}) {
		t.Fatalf("bob has %+v, %v", theirs, err)
	}
	after, err := f.stickers.List(t.Context(), "alice")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(before, after) {
		t.Fatalf("alice's stickers changed: %+v", after)
	}
	f.checkLedger(t)
}

func TestStickers_StopExactlyAtTheirLimits(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	pack := f.packs["alice"]
	repo := repository.NewSQLiteStickerRepo(f.DB, 1<<30)
	ids := []string{}
	for i := range models.MaxStickersPerUser - 1 {
		ids = append(ids, fmt.Sprintf("seed%04d", i))
	}
	if _, err := f.DB.Exec(`
		WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ?1 - 2)
		INSERT INTO sticker_files (id, sha256, file_url, file_size, mime_type, width, height)
		SELECT printf('seed%04d', i), printf('seed%04d', i), 'x', 1, 'image/png', 16, 16 FROM n`, models.MaxStickersPerUser); err != nil {
		t.Fatal(err)
	}
	if _, _, err := repo.Change(ctx, "alice", func(repo repository.StickerRepository) error {
		for _, id := range ids {
			if _, err := repo.Keep(ctx, "alice", id); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	var mu sync.Mutex
	var kept, refused int
	for n := range 6 {
		wg.Go(func() {
			_, err := f.stickers.Upload(context.Background(), "alice", pack, bytes.NewReader(picture(t, n, 32)))
			mu.Lock()
			defer mu.Unlock()
			if err == nil {
				kept++
			} else if pkg.CodeOf(err) == pkg.CodeStickerLimit {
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

	// One pack takes all of them, in the order given, and gives a new order back whole.
	if err := f.stickers.AddToPack(ctx, "alice", pack, ids...); err != nil {
		t.Fatal(err)
	}
	library, err := f.stickers.List(ctx, "alice")
	if err != nil {
		t.Fatal(err)
	}
	order := library.Packs[0].StickerIDs
	if len(library.Stickers) != models.MaxStickersPerUser || len(order) != models.MaxStickersPerUser || !slices.Equal(order[1:], ids) {
		t.Fatalf("%d saved, %d in the pack", len(library.Stickers), len(order))
	}
	slices.Reverse(order)
	if err := f.stickers.OrderStickers(ctx, "alice", pack, order); err != nil {
		t.Fatal(err)
	}
	if library, err = f.stickers.List(ctx, "alice"); err != nil || !slices.Equal(library.Packs[0].StickerIDs, order) {
		t.Fatalf("another order, %v", err)
	}

	for range models.MaxStickerPacks - 1 {
		if _, err := f.stickers.CreatePack(ctx, "alice", "more"); err != nil {
			t.Fatal(err)
		}
	}
	_, err = f.stickers.CreatePack(ctx, "alice", "one too many")
	wantCode(t, err, pkg.ErrBadRequest, pkg.CodeStickerPackLimit)
	f.checkLedger(t)
	if err := f.stickers.Unsave(ctx, "alice", ids...); err != nil {
		t.Fatal(err)
	}
	f.checkLedger(t)
}

func TestStickerPacks_AreOnlyGroupsOfWhatIsSaved(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	pack := f.packs["alice"]
	// Saved into no pack.
	alone, err := f.stickers.Upload(ctx, "alice", "", bytes.NewReader(picture(t, 1, 32)))
	if err != nil {
		t.Fatal(err)
	}
	f.sendInDM(t, "alice", alone.ID)
	grouped := f.upload(t, "alice", 2)
	second, err := f.stickers.CreatePack(ctx, "alice", "second")
	if err != nil {
		t.Fatal(err)
	}
	want := func(where string, saved []string, packs ...[]string) {
		t.Helper()
		library, err := f.stickers.List(ctx, "alice")
		if err != nil {
			t.Fatal(err)
		}
		if got := stickerIDs(library.Stickers); !slices.Equal(got, saved) {
			t.Fatalf("%s: saved %v, want %v", where, got, saved)
		}
		for i, ids := range packs {
			if !slices.Equal(library.Packs[i].StickerIDs, ids) {
				t.Fatalf("%s: pack %d holds %v, want %v", where, i, library.Packs[i].StickerIDs, ids)
			}
		}
		f.checkLedger(t)
	}
	both := []string{grouped.ID, alone.ID} // newest first
	want("after saving", both, []string{grouped.ID}, []string{})

	if err := f.stickers.AddToPack(ctx, "alice", second.ID, alone.ID, grouped.ID, alone.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.stickers.Upload(ctx, "alice", pack, bytes.NewReader(picture(t, 1, 32))); err != nil {
		t.Fatal(err)
	}
	want("in two packs", both, []string{grouped.ID, alone.ID}, []string{alone.ID, grouped.ID})
	if err := f.stickers.TakeFromPack(ctx, "alice", pack, grouped.ID, "nope"); err != nil {
		t.Fatal(err)
	}
	want("taken out of one", both, []string{alone.ID}, []string{alone.ID, grouped.ID})
	if err := f.stickers.DeletePack(ctx, "alice", second.ID); err != nil {
		t.Fatal(err)
	}
	want("the pack deleted", both, []string{alone.ID})
	if err := f.stickers.Unsave(ctx, "alice", alone.ID); err != nil {
		t.Fatal(err)
	}
	want("one deleted", []string{grouped.ID}, []string{})
	if _, err := f.stickers.Upload(ctx, "alice", "", bytes.NewReader(picture(t, 1, 32))); err != nil {
		t.Fatal(err)
	}
	want("saved again", []string{alone.ID, grouped.ID}, []string{})
	if n := f.count(t, `SELECT count(*) FROM sticker_unsaved`); n != 0 {
		t.Fatalf("%d saved stickers are remembered as deleted", n)
	}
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
	if err := f.stickers.TakeFromPack(ctx, "alice", pack, a); err != nil {
		t.Fatal(err)
	}
	if err := f.stickers.AddToPack(ctx, "alice", second.ID, a); err != nil {
		t.Fatal(err)
	}

	library, err := f.stickers.List(ctx, "alice")
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, p := range library.Packs {
		got = append(append(got, p.ID), p.StickerIDs...)
	}
	if want := []string{second.ID, a, pack, c, b}; !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	f.checkLedger(t)
}

// The charge follows what is kept through any order of changes.
func TestStickers_ChargeWhatIsSaved(t *testing.T) {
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
			case op < 5 || len(library.Stickers) == 0:
				_, err = f.stickers.Upload(ctx, user, []string{"", from.ID}[rng.IntN(2)], bytes.NewReader(picture(t, rng.IntN(12), 32)))
			case op < 6:
				err = f.stickers.DeletePack(ctx, user, from.ID)
			case op < 8:
				err = f.stickers.Unsave(ctx, user, library.Stickers[rng.IntN(len(library.Stickers))].ID)
			case op < 9:
				err = f.stickers.TakeFromPack(ctx, user, from.ID, from.StickerIDs...)
			default:
				err = f.stickers.AddToPack(ctx, user, to.ID, from.StickerIDs...)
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

// The answer to the first send was lost and the sticker was deleted meanwhile: the retry still finds the message.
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
	if err := f.stickers.Unsave(ctx, "alice", s.ID); err != nil {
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
			_, err := f.stickers.SaveFromMessage(ctx, tt.user, tt.source)
			if !errors.Is(err, pkg.ErrNotFound) || !strings.Contains(err.Error(), "sticker not found") {
				t.Fatalf("got %v", err)
			}
		})
	}

	// Still in the messages after alice let it go, and kept once however often bob saves it.
	if err := f.stickers.Unsave(ctx, "alice", s.ID); err != nil {
		t.Fatal(err)
	}
	for _, from := range []models.StickerSource{source("channel", inChannel.ID), source("dm", inDM.ID)} {
		saved, err := f.stickers.SaveFromMessage(ctx, "bob", from)
		if err != nil || *saved != *s {
			t.Fatalf("saved %+v, %v", saved, err)
		}
	}
	if n := f.count(t, `SELECT count(*) FROM sticker_saved WHERE user_id = 'bob'`); n != 1 {
		t.Fatalf("kept %d times", n)
	}
	f.checkLedger(t)
	f.sendInDM(t, "bob", s.ID)
}

// follower is a device that never reads everything again: it keeps a copy and asks for what changed since.
type follower struct {
	library models.StickerLibrary
	packs   map[string]models.StickerPack
}

func (d *follower) catchUp(t *testing.T, stickers StickerService, user string) (packsSent, stickersSent int) {
	t.Helper()
	news, err := stickers.List(t.Context(), user, d.library.Revision)
	if err != nil {
		t.Fatal(err)
	}
	if news.Full {
		d.packs, d.library.Stickers = map[string]models.StickerPack{}, nil
	}
	added, gone := len(news.Stickers), news.Gone
	moved := append(stickerIDs(news.Stickers), gone...)
	for _, held := range d.library.Stickers {
		if !slices.Contains(moved, held.ID) {
			news.Stickers = append(news.Stickers, held)
		}
	}
	for _, pack := range news.Packs {
		d.packs[pack.ID] = pack
	}
	d.library = *news
	d.library.Packs = []models.StickerPack{}
	for _, id := range news.PackOrder {
		pack, ok := d.packs[id]
		if !ok {
			t.Fatalf("pack %s is listed and was never sent", id)
		}
		d.library.Packs = append(d.library.Packs, pack)
	}
	return len(news.Packs), added
}

// Whatever happens to the packs, what changed since the last look brings a copy to the same state as reading everything.
func TestStickerChanges_BringACopyUpToDate(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	rng := rand.New(rand.NewPCG(7, 7))
	var device follower
	for step := range 400 {
		everything, err := f.stickers.List(ctx, "alice")
		if err != nil {
			t.Fatal(err)
		}
		packs := everything.Packs
		if len(packs) == 0 {
			if _, err := f.stickers.CreatePack(ctx, "alice", "again"); err != nil {
				t.Fatal(err)
			}
			continue
		}
		from, to := packs[rng.IntN(len(packs))], packs[rng.IntN(len(packs))]
		var change models.StickerChange
		service := f.stickers.service
		switch op := rng.IntN(13); {
		case op == 0 && len(packs) < 5:
			change, err = service.CreatePack(ctx, "alice", "pack")
		case op == 1:
			change, err = service.RenamePack(ctx, "alice", from.ID, fmt.Sprintf("name %d", step))
		case op == 2 && len(packs) > 2:
			change, err = service.DeletePack(ctx, "alice", from.ID)
		case op == 3:
			order := slices.Clone(everything.PackOrder)
			rng.Shuffle(len(order), func(i, j int) { order[i], order[j] = order[j], order[i] })
			change, err = service.OrderPacks(ctx, "alice", order)
		case op == 4 && len(from.StickerIDs) > 0:
			change, err = service.TakeFromPack(ctx, "alice", from.ID, from.StickerIDs[:1])
		case op == 5 && len(from.StickerIDs) > 0:
			change, err = service.AddToPack(ctx, "alice", to.ID, from.StickerIDs)
		case op == 6 && len(from.StickerIDs) > 1:
			slices.Reverse(from.StickerIDs)
			change, err = service.OrderStickers(ctx, "alice", from.ID, from.StickerIDs)
		case (op == 7 || op == 8) && len(everything.Stickers) > 0:
			change, err = service.Unsave(ctx, "alice", []string{everything.Stickers[rng.IntN(len(everything.Stickers))].ID})
		default:
			change, err = service.Upload(ctx, "alice", []string{"", from.ID}[rng.IntN(2)], bytes.NewReader(picture(t, rng.IntN(15), 32)))
		}
		if err != nil {
			t.Fatal(err)
		}
		if change.From != everything.Revision {
			t.Fatalf("step %d: started from %d, the library was at %d", step, change.From, everything.Revision)
		}
		if rng.IntN(3) > 0 {
			continue // the device misses this one and hears of the next
		}
		device.catchUp(t, service, "alice")
		want, err := f.stickers.List(ctx, "alice")
		if err != nil {
			t.Fatal(err)
		}
		got := device.library
		got.Full, got.Gone = true, []string{}
		if !reflect.DeepEqual(got, *want) {
			t.Fatalf("step %d: the copy is\n%+v\nwant\n%+v", step, got, *want)
		}
		if device.library.Revision != change.To {
			t.Fatalf("step %d: at %d, the change ended at %d", step, device.library.Revision, change.To)
		}
	}
}

// A change that is not counted reaches no other device.
func TestStickerChanges_EachOneIsCountedAndTold(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	service := f.stickers.service
	pack := f.packs["alice"]
	first, second := f.upload(t, "alice", 1), f.upload(t, "alice", 2)
	other, err := f.stickers.CreatePack(ctx, "alice", "other")
	if err != nil {
		t.Fatal(err)
	}
	steps := []struct {
		name  string
		write func() (models.StickerChange, error)
	}{
		{"create a pack", func() (models.StickerChange, error) { return service.CreatePack(ctx, "alice", "third") }},
		{"rename a pack", func() (models.StickerChange, error) { return service.RenamePack(ctx, "alice", pack, "new") }},
		{"upload", func() (models.StickerChange, error) {
			return service.Upload(ctx, "alice", pack, bytes.NewReader(picture(t, 3, 32)))
		}},
		{"order stickers", func() (models.StickerChange, error) {
			library, err := f.stickers.List(ctx, "alice")
			if err != nil {
				return models.StickerChange{}, err
			}
			at := slices.IndexFunc(library.Packs, func(p models.StickerPack) bool { return p.ID == pack })
			slices.Reverse(library.Packs[at].StickerIDs)
			return service.OrderStickers(ctx, "alice", pack, library.Packs[at].StickerIDs)
		}},
		{"order packs", func() (models.StickerChange, error) {
			library, err := f.stickers.List(ctx, "alice")
			if err != nil {
				return models.StickerChange{}, err
			}
			slices.Reverse(library.PackOrder)
			return service.OrderPacks(ctx, "alice", library.PackOrder)
		}},
		{"save into no pack", func() (models.StickerChange, error) {
			return service.Upload(ctx, "alice", "", bytes.NewReader(picture(t, 4, 32)))
		}},
		{"add to a pack", func() (models.StickerChange, error) {
			return service.AddToPack(ctx, "alice", other.ID, []string{first.ID})
		}},
		{"take from a pack", func() (models.StickerChange, error) {
			return service.TakeFromPack(ctx, "alice", pack, []string{second.ID})
		}},
		{"delete a sticker in no pack", func() (models.StickerChange, error) {
			return service.Unsave(ctx, "alice", []string{second.ID})
		}},
		{"delete an empty pack", func() (models.StickerChange, error) {
			empty, err := service.CreatePack(ctx, "alice", "empty")
			if err != nil {
				return models.StickerChange{}, err
			}
			f.hub.sent = nil
			return service.DeletePack(ctx, "alice", empty.Pack.ID)
		}},
	}
	for _, step := range steps {
		t.Run(step.name, func(t *testing.T) {
			f.hub.sent = nil
			change, err := step.write()
			if err != nil {
				t.Fatal(err)
			}
			if change.To <= change.From {
				t.Fatalf("not counted: %+v", change)
			}
			if len(f.hub.sent) != 1 || f.hub.sent[0].event.Data != (ws.StickersChangedData{From: change.From, To: change.To}) {
				t.Fatalf("told %+v, changed %+v", f.hub.sent, change)
			}
		})
	}
}

func TestStickerChanges_SendOnlyWhatChanged(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	service := f.stickers.service
	other, err := f.stickers.CreatePack(ctx, "alice", "other")
	if err != nil {
		t.Fatal(err)
	}
	f.upload(t, "alice", 1)
	var device follower
	if sent, _ := device.catchUp(t, service, "alice"); sent != 2 || !device.library.Full {
		t.Fatalf("the first look sent %d packs", sent)
	}
	if sent, stickers := device.catchUp(t, service, "alice"); sent != 0 || stickers != 0 || device.library.Full {
		t.Fatalf("nothing changed and %d packs were sent", sent)
	}

	f.hub.sent = nil
	change, err := service.RenamePack(ctx, "alice", other.ID, "renamed")
	if err != nil {
		t.Fatal(err)
	}
	if len(f.hub.sent) != 1 || f.hub.sent[0].event.Data != (ws.StickersChangedData{From: device.library.Revision, To: change.To}) {
		t.Fatalf("told %+v, changed %+v", f.hub.sent, change)
	}
	if sent, stickers := device.catchUp(t, service, "alice"); sent != 1 || stickers != 0 || device.packs[other.ID].Name != "renamed" {
		t.Fatalf("one pack changed and %d were sent", sent)
	}
	if err := f.stickers.OrderPacks(ctx, "alice", []string{other.ID, f.packs["alice"]}); err != nil {
		t.Fatal(err)
	}
	if sent, _ := device.catchUp(t, service, "alice"); sent != 0 || device.library.PackOrder[0] != other.ID {
		t.Fatalf("only the order changed and %d packs were sent", sent)
	}

	// One of many is saved, and one deleted: those two are told of, and nothing of the rest.
	for n := range 20 {
		if _, err := f.stickers.Upload(ctx, "alice", "", bytes.NewReader(picture(t, 40+n, 32))); err != nil {
			t.Fatal(err)
		}
	}
	device.catchUp(t, service, "alice")
	if _, err := f.stickers.Upload(ctx, "alice", "", bytes.NewReader(picture(t, 99, 32))); err != nil {
		t.Fatal(err)
	}
	if err := f.stickers.Unsave(ctx, "alice", device.library.Stickers[5].ID); err != nil {
		t.Fatal(err)
	}
	if sent, stickers := device.catchUp(t, service, "alice"); sent != 0 || stickers != 1 || len(device.library.Gone) != 1 || len(device.library.Stickers) != 21 {
		t.Fatalf("%d packs and %d stickers sent, %d gone, %d held", sent, stickers, len(device.library.Gone), len(device.library.Stickers))
	}

	// The picture is there already: nothing changes, and nobody is told.
	f.hub.sent = nil
	same, err := service.Upload(ctx, "alice", f.packs["alice"], bytes.NewReader(picture(t, 1, 32)))
	if err != nil || same.From != same.To || len(f.hub.sent) != 0 {
		t.Fatalf("%+v, %v, told %+v", same, err, f.hub.sent)
	}
	// Bob's packs are his own, and so are their numbers.
	before := device.library.Revision
	f.upload(t, "bob", 2)
	if device.catchUp(t, service, "alice"); device.library.Revision != before {
		t.Fatal("a change to bob's packs counted for alice")
	}

	ahead, err := service.List(ctx, "alice", device.library.Revision+5)
	if err != nil || !ahead.Full || len(ahead.Packs) != 2 {
		t.Fatalf("a revision this library never had got %+v, %v", ahead, err)
	}
}

// Only so many deletions are remembered: a copy from before them gets everything, one from after them does not.
func TestStickerChanges_ForgetOldDeletions(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	if _, err := f.DB.Exec(`
		WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1004)
		INSERT INTO sticker_files (id, sha256, file_url, file_size, mime_type, width, height)
		SELECT 'n' || i, 'n' || i, 'x', 1, 'image/png', 16, 16 FROM n`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.DB.Exec(`INSERT INTO sticker_saved (user_id, sticker_id, size) SELECT 'alice', id, 0 FROM sticker_files ORDER BY rowid`); err != nil {
		t.Fatal(err)
	}
	var early, late follower
	early.catchUp(t, f.stickers.service, "alice")
	for i := range 3 {
		if err := f.stickers.Unsave(ctx, "alice", fmt.Sprintf("n%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	late.catchUp(t, f.stickers.service, "alice")
	rest := []string{}
	for i := 3; i < 1003; i++ {
		rest = append(rest, fmt.Sprintf("n%d", i))
	}
	if err := f.stickers.Unsave(ctx, "alice", rest...); err != nil {
		t.Fatal(err)
	}

	if n := f.count(t, `SELECT count(*) FROM sticker_unsaved`); n != 1000 {
		t.Fatalf("%d deletions are remembered", n)
	}
	early.catchUp(t, f.stickers.service, "alice")
	late.catchUp(t, f.stickers.service, "alice")
	if !early.library.Full || late.library.Full {
		t.Fatalf("everything again: early %v, late %v", early.library.Full, late.library.Full)
	}
	want := []string{"n1004", "n1003"}
	if a, b := stickerIDs(early.library.Stickers), stickerIDs(late.library.Stickers); !slices.Equal(a, want) || !slices.Equal(b, want) {
		t.Fatalf("early has %d, late has %d", len(a), len(b))
	}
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
	if err := f.stickers.Unsave(t.Context(), "alice", ids[last]); err != nil {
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

func TestStickerToSend_GoesOutWithoutBeingSaved(t *testing.T) {
	f := newStickerFixture(t)
	f.upload(t, "alice", 1)
	f.hub.sent = nil

	sticker := f.toSend(t, "alice", 2)
	if again := f.toSend(t, "alice", 2); again.ID != sticker.ID {
		t.Fatalf("the same picture became %s and %s", sticker.ID, again.ID)
	}
	if len(f.hub.sent) != 0 {
		t.Fatalf("devices were told of a change to the packs: %+v", f.hub.sent)
	}
	sent := f.sendInDM(t, "alice", sticker.ID)
	f.sendInChannel(t, "alice", sticker.ID)
	if sent.Sticker == nil || sent.Sticker.ID != sticker.ID || sent.Sticker.FileURL != sticker.FileURL {
		t.Fatalf("sent %+v, uploaded %+v", sent.Sticker, sticker)
	}

	library, err := f.stickers.List(t.Context(), "alice")
	if err != nil {
		t.Fatal(err)
	}
	if len(library.Stickers) != 1 || len(library.Recent) != 0 || f.count(t, `SELECT count(*) FROM sticker_recents`) != 0 {
		t.Fatalf("library %+v", library)
	}
	f.checkLedger(t)
	// Handing it over is what gives the right to send it: to alice, and to nobody who only saw the message.
	_, _, err = f.dms.SendMessage(t.Context(), "bob", f.dm, &models.CreateDMMessageRequest{StickerID: sticker.ID}, nil)
	wantCode(t, err, pkg.ErrBadRequest, pkg.CodeStickerUnavailable)
	if _, err := f.stickers.SaveFromMessage(t.Context(), "bob", models.StickerSource{Kind: "dm", MessageID: sent.ID}); err != nil {
		t.Fatal(err)
	}
}

func TestStickerToSend_IsCheckedAndBlockedLikeAnyOther(t *testing.T) {
	f := newStickerFixture(t)
	_, err := f.stickers.UploadToSend(t.Context(), "alice", strings.NewReader("<html></html>"))
	wantCode(t, err, pkg.ErrBadRequest, pkg.CodeStickerInvalidImage)

	sticker := f.toSend(t, "alice", 1)
	f.takeDown(t, sticker.ID)
	_, err = f.stickers.UploadToSend(t.Context(), "alice", bytes.NewReader(picture(t, 1, 32)))
	wantCode(t, err, pkg.ErrForbidden, pkg.CodeStickerRemoved)
	_, _, err = f.dms.SendMessage(t.Context(), "alice", f.dm, &models.CreateDMMessageRequest{StickerID: sticker.ID}, nil)
	wantCode(t, err, pkg.ErrBadRequest, pkg.CodeStickerUnavailable)

	if _, err := f.DB.Exec(`INSERT INTO user_storage (user_id, bytes_used, quota_bytes, updated_at) VALUES ('bob', 0, 10, '')`); err != nil {
		t.Fatal(err)
	}
	if _, err = f.stickers.UploadToSend(t.Context(), "bob", bytes.NewReader(picture(t, 9, 32))); !errors.Is(err, pkg.ErrQuotaExceeded) {
		t.Fatalf("got %v", err)
	}
	if n := f.count(t, `SELECT count(*) FROM sticker_files`); n != 1 || f.stored(t) != 1 {
		t.Fatalf("%d rows, %d files after a refusal", n, f.stored(t))
	}
	f.checkLedger(t)
}

func TestStickerToSend_HoldsOnlyTheNewest(t *testing.T) {
	f := newStickerFixture(t)
	first, second := f.toSend(t, "alice", 0), f.toSend(t, "alice", 1)
	if _, err := f.DB.Exec(`UPDATE sticker_outgoing SET added_at = CASE sticker_id WHEN ? THEN 1 ELSE 2 END`, first.ID); err != nil {
		t.Fatal(err)
	}
	f.toSend(t, "alice", 0) // handed over again: the second is the oldest now
	for n := range models.MaxOutgoingStickers - 1 {
		f.toSend(t, "alice", n+2)
	}

	if n := f.count(t, `SELECT count(*) FROM sticker_outgoing WHERE user_id = 'alice'`); n != models.MaxOutgoingStickers {
		t.Fatalf("%d stay", n)
	}
	f.sendInDM(t, "alice", first.ID)
	_, _, err := f.dms.SendMessage(t.Context(), "alice", f.dm, &models.CreateDMMessageRequest{StickerID: second.ID}, nil)
	wantCode(t, err, pkg.ErrBadRequest, pkg.CodeStickerUnavailable)
	f.checkLedger(t)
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
	if err := f.stickers.Unsave(ctx, "alice", unused.ID, inChannel.ID, inDM.ID, inGroup.ID, blocked.ID); err != nil {
		t.Fatal(err)
	}
	toSend, forgotten := f.toSend(t, "alice", 7), f.toSend(t, "alice", 8)
	if _, err := f.DB.Exec(`UPDATE sticker_outgoing SET added_at = ? WHERE sticker_id = ?`,
		time.Now().Add(-models.OutgoingStickerLife-time.Hour).UnixMilli(), forgotten.ID); err != nil {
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
	want := []string{kept.ID, inChannel.ID, inDM.ID, inGroup.ID, blocked.ID, toSend.ID}
	slices.Sort(left)
	slices.Sort(want)
	if !slices.Equal(left, want) || slices.Contains(left, unused.ID) || st.stickersDropped != 2 {
		t.Fatalf("left %v, want %v", left, want)
	}
	f.checkLedger(t)
	// The two unused ones and the one taken down are off the disk.
	if f.stored(t) != 5 || st.orphansDeleted != 3 {
		t.Fatalf("%d files left, %d deleted", f.stored(t), st.orphansDeleted)
	}
}

func TestStickers_OfADeletedAccountStayForOthers(t *testing.T) {
	f := newStickerFixture(t)
	ctx := t.Context()
	s := f.upload(t, "alice", 1)
	sent := f.sendInDM(t, "alice", s.ID)
	f.toSend(t, "alice", 2)

	if _, err := repository.NewSQLiteUserRepo(f.DB).HardDeleteUser(ctx, "alice", false); err != nil {
		t.Fatal(err)
	}

	for _, q := range []string{
		`SELECT count(*) FROM sticker_packs WHERE user_id = 'alice'`,
		`SELECT count(*) FROM sticker_saved WHERE user_id = 'alice'`,
		`SELECT count(*) FROM sticker_unsaved WHERE user_id = 'alice'`,
		`SELECT count(*) FROM sticker_libraries WHERE user_id = 'alice'`,
		`SELECT count(*) FROM sticker_pack_items WHERE user_id = 'alice'`,
		`SELECT count(*) FROM sticker_recents WHERE user_id = 'alice'`,
		`SELECT count(*) FROM sticker_outgoing WHERE user_id = 'alice'`,
		`SELECT count(*) FROM sticker_files WHERE uploaded_by = 'alice'`,
	} {
		if n := f.count(t, q); n != 0 {
			t.Errorf("%s: %d", q, n)
		}
	}
	saved, err := f.stickers.SaveFromMessage(ctx, "bob", models.StickerSource{Kind: "dm", MessageID: sent.ID})
	if err != nil || saved.ID != s.ID {
		t.Fatalf("saved %+v, %v", saved, err)
	}
}
