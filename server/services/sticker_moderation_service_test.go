package services

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/ws"
)

// everyoneHub keeps what went to every connected client apart from what went to one user.
type everyoneHub struct {
	*announceHub
	mu  sync.Mutex
	all []ws.Event
}

func (h *everyoneHub) BroadcastToAll(e ws.Event) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.all = append(h.all, e)
}

type logged struct {
	admin, message string
	about          map[string]string
}

type logSpy struct {
	mu   sync.Mutex
	rows []logged
}

func (l *logSpy) Log(_ models.LogLevel, _ models.LogCategory, userID, _ *string, message string, about map[string]string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.rows = append(l.rows, logged{*userID, message, about})
}

// takedownFixture adds an admin, ada, and reporting to the sticker fixture.
type takedownFixture struct {
	*stickerFixture
	everyone   *everyoneHub
	log        *logSpy
	reports    ReportService
	moderation StickerModerationService
}

func newTakedownFixture(t *testing.T, deleter FileDeleter) *takedownFixture {
	t.Helper()
	f := &takedownFixture{stickerFixture: newStickerFixture(t), log: &logSpy{}}
	f.User("ada")
	f.everyone = &everyoneHub{announceHub: f.hub}
	locator := files.NewLocator(f.dir, "")
	if deleter == nil {
		deleter = locator
	}
	cleanup := NewFileCleanupService(f.DB, deleter, &testutil.MockStorageService{}, nil, repository.NewSQLiteCleanupRepo(f.DB))
	f.moderation = NewStickerModerationService(repository.NewSQLiteStickerModerationRepo(f.DB), locator, cleanup, f.everyone, markingSigner{}, f.log)
	f.reports = NewReportService(repository.NewSQLiteReportRepo(f.DB), nil, repository.NewSQLiteUserRepo(f.DB), nil, repository.NewSQLiteRoleRepo(f.DB),
		repository.NewSQLiteMessageRepo(f.DB), repository.NewSQLiteDMRepo(f.DB), nil, f.perms, nil, markingSigner{}, nil)
	return f
}

func (f *takedownFixture) exec(t *testing.T, query string, args ...any) {
	t.Helper()
	if _, err := f.DB.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}

// onDisk is how many files of a kind there are.
func (f *takedownFixture) onDisk(t *testing.T, kind files.Kind) int {
	t.Helper()
	found, err := filepath.Glob(filepath.Join(f.dir, string(kind), "*", "*"))
	if err != nil {
		t.Fatal(err)
	}
	return len(found)
}

// opens reports whether an address leads to a file, whoever asks.
func (f *takedownFixture) opens(t *testing.T, url string) bool {
	t.Helper()
	path, err := files.NewLocator(f.dir, "").ResolveServePath(strings.TrimPrefix(strings.Split(url, "?")[0], files.URLPathPrefix+"/"))
	if err != nil {
		return false
	}
	_, err = os.Stat(path)
	return err == nil
}

func (f *takedownFixture) removed(t *testing.T) []models.RemovedSticker {
	t.Helper()
	removed, total, err := f.moderation.ListRemoved(t.Context(), 20, 0)
	if err != nil || total != len(removed) {
		t.Fatalf("removed %+v, %d, %v", removed, total, err)
	}
	return removed
}

func (f *takedownFixture) report(t *testing.T, reporter, target string, about models.CreateReportRequest) string {
	t.Helper()
	about.Reason, about.Description = "spam", "ten characters or more"
	report, err := f.reports.CreateReport(t.Context(), reporter, target, &about)
	if err != nil {
		t.Fatal(err)
	}
	return report.ID
}

// listed is the report as the admin sees it.
func (f *takedownFixture) listed(t *testing.T, id string) models.ReportWithUsers {
	t.Helper()
	reports, _, err := f.reports.ListReports(t.Context(), "", 100, 0)
	if err != nil {
		t.Fatal(err)
	}
	i := slices.IndexFunc(reports, func(r models.ReportWithUsers) bool { return r.ID == id })
	if i < 0 {
		t.Fatalf("report %s is not listed", id)
	}
	return reports[i]
}

// groupMessage puts a message of alice into a group she shares with bob.
func (f *takedownFixture) groupMessage(t *testing.T, id string, sticker any) {
	t.Helper()
	// In one transaction: the group and its owner's membership need each other.
	err := database.WithTx(t.Context(), f.DB, func(tx *sql.Tx) error {
		for _, q := range []string{
			`INSERT OR IGNORE INTO group_dms (id, name, owner_id) VALUES ('g', 'g', 'alice')`,
			`INSERT OR IGNORE INTO group_dm_members (id, group_id, user_id) VALUES ('ga', 'g', 'alice'), ('gb', 'g', 'bob')`,
		} {
			if _, err := tx.Exec(q); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	f.exec(t, `INSERT INTO group_dm_messages (id, group_id, seq, user_id, content, sticker_id)
		SELECT ?, 'g', coalesce(max(seq), 0) + 100, 'alice', 'Sticker', ? FROM group_dm_messages`, id, sticker)
}

func TestReport_OfAStickerShowsTheAdminThePicture(t *testing.T) {
	f := newTakedownFixture(t, nil)
	sticker := f.upload(t, "alice", 1)
	f.groupMessage(t, "gm", sticker.ID)
	f.groupMessage(t, "gt", nil)
	text, _, err := f.messages.Create(t.Context(), f.channel, "alice", &models.CreateMessageRequest{Content: "Sticker"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	want := &models.MessageSticker{ID: sticker.ID, FileURL: sticker.FileURL, Width: 32, Height: 32}
	for name, tt := range map[string]struct {
		about models.CreateReportRequest
		want  *models.MessageSticker
	}{
		"channel":        {models.CreateReportRequest{MessageID: f.sendInChannel(t, "alice", sticker.ID).ID}, want},
		"dm":             {models.CreateReportRequest{DMMessageID: f.sendInDM(t, "alice", sticker.ID).ID}, want},
		"group":          {models.CreateReportRequest{GroupDMMessageID: "gm", GroupMembershipID: "gb"}, want},
		"text":           {models.CreateReportRequest{MessageID: text.ID}, nil},
		"text in groups": {models.CreateReportRequest{GroupDMMessageID: "gt", GroupMembershipID: "gb"}, nil},
		"profile":        {models.CreateReportRequest{}, nil},
	} {
		if got := f.listed(t, f.report(t, "bob", "alice", tt.about)).Sticker; !reflect.DeepEqual(got, tt.want) {
			t.Errorf("%s: %+v, want %+v", name, got, tt.want)
		}
	}
}

func TestStickerRemoval_TakesItFromEveryoneAtOnce(t *testing.T) {
	f := newTakedownFixture(t, nil)
	ctx := t.Context()
	bad, good := f.upload(t, "alice", 1), f.upload(t, "alice", 2)
	inChannel, inDM := f.sendInChannel(t, "alice", bad.ID), f.sendInDM(t, "alice", bad.ID)
	f.groupMessage(t, "gm", bad.ID)
	f.upload(t, "bob", 1)
	f.toSend(t, "eve", 1)
	devices := map[string]*follower{"alice": {}, "bob": {}, "eve": {}}
	for user, device := range devices {
		device.catchUp(t, f.stickers.service, user)
	}
	report := f.report(t, "bob", "alice", models.CreateReportRequest{DMMessageID: inDM.ID})

	usage, err := f.moderation.ReportedUsage(ctx, report)
	if err != nil || *usage != (models.StickerUsage{KeptBy: 2, Messages: 3}) {
		t.Fatalf("usage %+v, %v", usage, err)
	}
	f.hub.sent = nil
	if err := f.moderation.RemoveReported(ctx, report, "ada"); err != nil {
		t.Fatal(err)
	}

	if len(f.everyone.all) != 1 || !reflect.DeepEqual(f.everyone.all[0].Data, ws.StickerModeratedData{StickerID: bad.ID}) {
		t.Fatalf("told everybody %+v", f.everyone.all)
	}
	for user, device := range devices {
		told := f.hub.eventsFor(user, ws.OpStickersChanged)
		if user == "eve" {
			if len(told) != 0 {
				t.Errorf("eve saved nothing and was told %+v", told)
			}
			continue
		}
		change, _ := told[0].Data.(ws.StickersChangedData)
		if len(told) != 1 || change.From != device.library.Revision {
			t.Fatalf("%s was at %d and was told %+v", user, device.library.Revision, told)
		}
		device.catchUp(t, f.stickers.service, user)
		if device.library.Revision != change.To || slices.Contains(stickerIDs(device.library.Stickers), bad.ID) || slices.Contains(device.library.Packs[0].StickerIDs, bad.ID) {
			t.Errorf("%s still has it: %+v", user, device.library)
		}
	}
	f.checkLedger(t)
	if f.stored(t) != 1 || f.opens(t, bad.FileURL) {
		t.Fatalf("%d files, want only the other sticker's", f.stored(t))
	}
	if n := f.count(t, `SELECT (SELECT count(*) FROM sticker_outgoing) + (SELECT count(*) FROM sticker_recents WHERE sticker_id = ?)`, bad.ID); n != 0 {
		t.Fatalf("%d ways left to use it", n)
	}

	for name, try := range map[string]func() error{
		"upload": func() error {
			_, err := f.stickers.Upload(ctx, "eve", "", bytes.NewReader(picture(t, 1, 32)))
			return err
		},
		"keyboard": func() error {
			_, err := f.stickers.UploadToSend(ctx, "eve", bytes.NewReader(picture(t, 1, 32)))
			return err
		},
		"save": func() error {
			_, err := f.stickers.SaveFromMessage(ctx, "bob", models.StickerSource{Kind: "channel", MessageID: inChannel.ID})
			return err
		},
	} {
		if err := try(); !errors.Is(err, pkg.ErrForbidden) {
			t.Errorf("%s: %v", name, err)
		}
	}
	_, _, err = f.messages.Create(ctx, f.channel, "alice", &models.CreateMessageRequest{StickerID: bad.ID}, nil)
	wantCode(t, err, pkg.ErrBadRequest, pkg.CodeStickerUnavailable)
	f.sendInDM(t, "alice", good.ID)

	page, err := f.dms.GetMessages(ctx, "bob", f.dm, "", 50)
	if err != nil {
		t.Fatal(err)
	}
	if got := page.Messages[0].Sticker; !got.Removed || got.FileURL != "" {
		t.Fatalf("the message shows %+v", got)
	}
	row := f.listed(t, report)
	// Only an admin has an address that still opens it.
	if row.Status != models.ReportStatusResolved || *row.ResolvedBy != "ada" || !row.Sticker.Removed ||
		!strings.HasPrefix(row.Sticker.FileURL, files.URLPathPrefix+"/removed-stickers/") || !strings.HasSuffix(row.Sticker.FileURL, "?sig") || !f.opens(t, row.Sticker.FileURL) {
		t.Fatalf("report %+v, sticker %+v", row.Report, row.Sticker)
	}
	want := []logged{{"ada", "sticker removed everywhere", map[string]string{"sticker_id": bad.ID, "report_id": report, "kept_by": "2", "messages": "3"}}}
	if !reflect.DeepEqual(f.log.rows, want) {
		t.Fatalf("log %+v", f.log.rows)
	}
}

func TestStickerRemoval_HappensOnce(t *testing.T) {
	var mu sync.Mutex
	var deleted []string
	f := newTakedownFixture(t, &testutil.MockFileDeleter{DeleteFromURLCheckedFn: func(url string) error {
		mu.Lock()
		defer mu.Unlock()
		deleted = append(deleted, url)
		return nil
	}})
	f.User("ben")
	sticker := f.upload(t, "alice", 1)
	about := models.CreateReportRequest{DMMessageID: f.sendInDM(t, "alice", sticker.ID).ID}
	first := f.report(t, "bob", "alice", about)
	other := f.report(t, "bob", "alice", models.CreateReportRequest{MessageID: f.sendInChannel(t, "alice", sticker.ID).ID})

	var wg sync.WaitGroup
	for i := range 10 {
		wg.Go(func() {
			if err := f.moderation.RemoveReported(context.Background(), first, []string{"ada", "ben"}[i%2]); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	// Whoever came second deleted at most the copy they made.
	open := slices.DeleteFunc(slices.Clone(deleted), func(url string) bool { return strings.Contains(url, "/removed-stickers/") })
	if len(open) != 1 || slices.Contains(deleted, f.removed(t)[0].FileURL[:len(f.removed(t)[0].FileURL)-len("?sig")]) || len(f.everyone.all) != 1 || len(f.log.rows) != 1 {
		t.Fatalf("deleted %v, told %d times, logged %d times", deleted, len(f.everyone.all), len(f.log.rows))
	}
	if by := *f.listed(t, first).ResolvedBy; by != f.log.rows[0].admin {
		t.Fatalf("resolved by %s, removed by %s", by, f.log.rows[0].admin)
	}
	// Another report about it is its own: it may be about another user. It stays open and can be closed the same way.
	if row := f.listed(t, other); row.Status != models.ReportStatusPending || !row.Sticker.Removed {
		t.Fatalf("the other report %+v", row)
	}
	if err := f.moderation.RemoveReported(t.Context(), other, "ada"); err != nil {
		t.Fatal(err)
	}
	if row := f.listed(t, other); row.Status != models.ReportStatusResolved || len(f.log.rows) != 1 {
		t.Fatalf("the other report %+v, deleted %v", row, deleted)
	}
}

func TestStickerRemoval_RefusesWhatIsNoReportedSticker(t *testing.T) {
	f := newTakedownFixture(t, nil)
	profile := f.report(t, "bob", "alice", models.CreateReportRequest{})
	for id, want := range map[string]error{"nope": pkg.ErrNotFound, profile: pkg.ErrBadRequest} {
		if _, err := f.moderation.ReportedUsage(t.Context(), id); !errors.Is(err, want) {
			t.Errorf("usage of %s: %v", id, err)
		}
		if err := f.moderation.RemoveReported(t.Context(), id, "ada"); !errors.Is(err, want) {
			t.Errorf("removal of %s: %v", id, err)
		}
	}
	if row := f.listed(t, profile); row.Status != models.ReportStatusPending {
		t.Fatalf("closed %+v", row)
	}
}

func TestStickerRemoval_QueuesAFileTheDiskKeeps(t *testing.T) {
	f := newTakedownFixture(t, &testutil.MockFileDeleter{DeleteFromURLCheckedFn: func(string) error { return errors.New("disk") }})
	sticker := f.upload(t, "alice", 1)
	report := f.report(t, "bob", "alice", models.CreateReportRequest{DMMessageID: f.sendInDM(t, "alice", sticker.ID).ID})
	if err := f.moderation.RemoveReported(t.Context(), report, "ada"); err != nil {
		t.Fatal(err)
	}
	due, err := repository.NewSQLiteCleanupRepo(f.DB).ListDueRetries(t.Context(), timeNow().AddDate(0, 0, 1), 10)
	if err != nil || len(due) != 1 || due[0].FileURL != strings.Split(sticker.FileURL, "?")[0] {
		t.Fatalf("queued %+v, %v", due, err)
	}
	if !f.listed(t, report).Sticker.Removed {
		t.Fatal("still shown")
	}
}

// Whoever sends, saves or uploads it while it is being removed: nobody has it afterwards, and the books are right.
func TestStickerRemoval_WinsAgainstWhatHappensMeanwhile(t *testing.T) {
	f := newTakedownFixture(t, nil)
	sticker := f.upload(t, "alice", 1)
	source := f.sendInDM(t, "alice", sticker.ID)
	report := f.report(t, "bob", "alice", models.CreateReportRequest{DMMessageID: source.ID})
	data := picture(t, 1, 32)
	ctx := context.Background()
	refused := func(err error) {
		if err != nil && !errors.Is(err, pkg.ErrForbidden) && !errors.Is(err, pkg.ErrBadRequest) {
			t.Error(err)
		}
	}
	var wg sync.WaitGroup
	start := make(chan struct{})
	for range 8 {
		for _, act := range []func() error{
			func() error { _, err := f.stickers.Upload(ctx, "eve", "", bytes.NewReader(data)); return err },
			func() error { _, err := f.stickers.UploadToSend(ctx, "bob", bytes.NewReader(data)); return err },
			func() error {
				_, err := f.stickers.SaveFromMessage(ctx, "bob", models.StickerSource{Kind: "dm", MessageID: source.ID})
				return err
			},
			func() error {
				_, _, err := f.dms.SendMessage(ctx, "alice", f.dm, &models.CreateDMMessageRequest{StickerID: sticker.ID}, nil)
				return err
			},
		} {
			wg.Go(func() { <-start; refused(act()) })
		}
	}
	wg.Go(func() {
		<-start
		if err := f.moderation.RemoveReported(ctx, report, "ada"); err != nil {
			t.Error(err)
		}
	})
	close(start)
	wg.Wait()
	n := f.count(t, `SELECT (SELECT count(*) FROM sticker_saved) + (SELECT count(*) FROM sticker_outgoing) + (SELECT count(*) FROM sticker_recents) + (SELECT count(*) FROM sticker_pack_items)`)
	if n != 0 || f.stored(t) != 0 {
		t.Fatalf("%d rows and %d files left", n, f.stored(t))
	}
	f.checkLedger(t)
}

// takenDown uploads a sticker, sends it to bob, and has ada remove it.
func (f *takedownFixture) takenDown(t *testing.T, n int) (sticker *models.Sticker, message, report string) {
	t.Helper()
	sticker = f.upload(t, "alice", n)
	message = f.sendInDM(t, "alice", sticker.ID).ID
	report = f.report(t, "bob", "alice", models.CreateReportRequest{DMMessageID: message})
	if err := f.moderation.RemoveReported(t.Context(), report, "ada"); err != nil {
		t.Fatal(err)
	}
	return sticker, message, report
}

func TestStickerRestore_ShowsItAgainInTheMessages(t *testing.T) {
	f := newTakedownFixture(t, nil)
	ctx := t.Context()
	sticker, message, report := f.takenDown(t, 1)
	listed := f.removed(t)
	if len(listed) != 1 {
		t.Fatalf("listed %+v", listed)
	}
	if r := listed[0]; r.ID != sticker.ID || r.Width != 32 || !f.opens(t, r.FileURL) || *r.RemovedBy != "user_ada" || *r.ReportID != report ||
		*r.Reason != "spam" || *r.ReportedUsername != "user_alice" || !strings.HasSuffix(r.RemovedAt, "Z") {
		t.Fatalf("listed %+v", r)
	}

	if err := f.moderation.Restore(ctx, sticker.ID, "ada"); err != nil {
		t.Fatal(err)
	}

	page, err := f.dms.GetMessages(ctx, "bob", f.dm, "", 50)
	if err != nil {
		t.Fatal(err)
	}
	if got := page.Messages[0].Sticker; got.Removed || !f.opens(t, got.FileURL) {
		t.Fatalf("the message shows %+v", got)
	}
	if len(f.removed(t)) != 0 || f.opens(t, listed[0].FileURL) || f.onDisk(t, files.KindRemovedSticker) != 0 || f.stored(t) != 1 {
		t.Fatalf("still taken down: %+v, %d and %d files", f.removed(t), f.onDisk(t, files.KindRemovedSticker), f.stored(t))
	}
	if last := f.everyone.all[len(f.everyone.all)-1]; last.Op != ws.OpStickerRestored || !reflect.DeepEqual(last.Data, ws.StickerModeratedData{StickerID: sticker.ID}) {
		t.Fatalf("told everybody %+v", last)
	}
	if last := f.log.rows[len(f.log.rows)-1]; last.message != "sticker restored" || last.admin != "ada" || last.about["sticker_id"] != sticker.ID {
		t.Fatalf("log %+v", last)
	}
	// Nobody has it saved, and everybody can save or upload it again.
	if n := f.count(t, `SELECT count(*) FROM sticker_saved`); n != 0 {
		t.Fatalf("saved %d times", n)
	}
	if saved, err := f.stickers.SaveFromMessage(ctx, "bob", models.StickerSource{Kind: "dm", MessageID: message}); err != nil || saved.ID != sticker.ID {
		t.Fatalf("saved %+v, %v", saved, err)
	}
	if again := f.upload(t, "alice", 1); again.ID != sticker.ID {
		t.Fatalf("stored twice: %+v", again)
	}
	f.checkLedger(t)
	// The report it was removed for can remove it once more.
	if row := f.listed(t, report); row.Sticker.Removed || !f.opens(t, row.Sticker.FileURL) {
		t.Fatalf("report shows %+v", row.Sticker)
	}
	if err := f.moderation.RemoveReported(ctx, report, "ada"); err != nil || len(f.removed(t)) != 1 {
		t.Fatalf("removed again: %+v, %v", f.removed(t), err)
	}
}

func TestStickerPurge_DeletesThePictureAndKeepsTheBlock(t *testing.T) {
	f := newTakedownFixture(t, nil)
	ctx := t.Context()
	sticker, _, report := f.takenDown(t, 1)
	if err := f.moderation.Purge(ctx, sticker.ID, "ada"); err != nil {
		t.Fatal(err)
	}
	if f.onDisk(t, files.KindRemovedSticker) != 0 || f.stored(t) != 0 || len(f.removed(t)) != 0 {
		t.Fatalf("left %d and %d files, listed %+v", f.onDisk(t, files.KindRemovedSticker), f.stored(t), f.removed(t))
	}
	if row := f.listed(t, report); !row.Sticker.Removed || row.Sticker.FileURL != "" {
		t.Fatalf("report shows %+v", row.Sticker)
	}
	_, err := f.stickers.Upload(ctx, "bob", "", bytes.NewReader(picture(t, 1, 32)))
	wantCode(t, err, pkg.ErrForbidden, pkg.CodeStickerRemoved)
	if last := f.log.rows[len(f.log.rows)-1]; last.message != "removed sticker deleted for good" || last.about["sticker_id"] != sticker.ID {
		t.Fatalf("log %+v", last)
	}
	for name, act := range map[string]func(context.Context, string, string) error{"restore": f.moderation.Restore, "purge": f.moderation.Purge} {
		if err := act(ctx, sticker.ID, "ada"); !errors.Is(err, pkg.ErrNotFound) {
			t.Errorf("%s after that: %v", name, err)
		}
	}
}

func TestStickerRestore_RefusesWhatIsNotTakenDownOrHasNoFile(t *testing.T) {
	f := newTakedownFixture(t, nil)
	kept := f.upload(t, "alice", 2)
	for _, id := range []string{kept.ID, "nope"} {
		for name, act := range map[string]func(context.Context, string, string) error{"restore": f.moderation.Restore, "purge": f.moderation.Purge} {
			if err := act(t.Context(), id, "ada"); !errors.Is(err, pkg.ErrNotFound) {
				t.Errorf("%s of %s: %v", name, id, err)
			}
		}
	}
	if !f.opens(t, kept.FileURL) {
		t.Fatal("a sticker in use lost its file")
	}
	// The file went some other way: a message must not get an address that leads nowhere.
	sticker, _, _ := f.takenDown(t, 1)
	if err := os.RemoveAll(filepath.Join(f.dir, string(files.KindRemovedSticker))); err != nil {
		t.Fatal(err)
	}
	wantCode(t, f.moderation.Restore(t.Context(), sticker.ID, "ada"), pkg.ErrConflict, pkg.CodeStickerFileGone)
	if len(f.removed(t)) != 1 {
		t.Fatal("no longer listed")
	}
	if err := f.moderation.Purge(t.Context(), sticker.ID, "ada"); err != nil {
		t.Fatal(err)
	}
}

func TestStickerRemoval_WorksWithoutAFile(t *testing.T) {
	f := newTakedownFixture(t, nil)
	sticker := f.upload(t, "alice", 1)
	report := f.report(t, "bob", "alice", models.CreateReportRequest{DMMessageID: f.sendInDM(t, "alice", sticker.ID).ID})
	if err := os.RemoveAll(filepath.Join(f.dir, string(files.KindSticker))); err != nil {
		t.Fatal(err)
	}
	if err := f.moderation.RemoveReported(t.Context(), report, "ada"); err != nil {
		t.Fatal(err)
	}
	if row := f.listed(t, report); !row.Sticker.Removed || row.Sticker.FileURL != "" || len(f.removed(t)) != 0 {
		t.Fatalf("report shows %+v, listed %+v", row.Sticker, f.removed(t))
	}
}

// interrupted does something else right after a file was copied.
type interrupted struct {
	StickerFileCopier
	then func()
}

func (c interrupted) CopyFile(url string, kind files.Kind, scopeID string) (string, error) {
	copied, err := c.StickerFileCopier.CopyFile(url, kind, scopeID)
	c.then()
	return copied, err
}

func TestStickerRestore_LeavesNothingWhenItIsDeletedMeanwhile(t *testing.T) {
	f := newTakedownFixture(t, nil)
	sticker, _, _ := f.takenDown(t, 1)
	service := f.moderation.(*stickerModerationService)
	service.copier = interrupted{service.copier, func() {
		if err := f.moderation.Purge(t.Context(), sticker.ID, "ben"); err != nil {
			t.Error(err)
		}
	}}
	if err := f.moderation.Restore(t.Context(), sticker.ID, "ada"); !errors.Is(err, pkg.ErrNotFound) {
		t.Fatalf("restored what was deleted for good: %v", err)
	}
	if n := f.stored(t) + f.onDisk(t, files.KindRemovedSticker); n != 0 {
		t.Fatalf("%d files left", n)
	}
}

// interruptedRepo does something else right after a report's sticker was read.
type interruptedRepo struct {
	repository.StickerModerationRepository
	then func()
}

func (r *interruptedRepo) Reported(ctx context.Context, reportID string) (*models.ReportedSticker, error) {
	sticker, err := r.StickerModerationRepository.Reported(ctx, reportID)
	if then := r.then; then != nil {
		r.then = nil
		then()
	}
	return sticker, err
}

// A removal that read "removed already" and finds the sticker back has no copy of it. That must not cost the picture.
func TestStickerRemoval_KeepsThePictureOfOneRestoredMeanwhile(t *testing.T) {
	f := newTakedownFixture(t, nil)
	sticker, _, report := f.takenDown(t, 1)
	service := f.moderation.(*stickerModerationService)
	service.repo = &interruptedRepo{service.repo, func() {
		if err := f.moderation.Restore(t.Context(), sticker.ID, "ben"); err != nil {
			t.Error(err)
		}
	}}
	if err := f.moderation.RemoveReported(t.Context(), report, "ada"); err != nil {
		t.Fatal(err)
	}
	listed := f.removed(t)
	if len(listed) != 1 || !f.opens(t, listed[0].FileURL) || f.stored(t) != 0 || f.onDisk(t, files.KindRemovedSticker) != 1 {
		t.Fatalf("listed %+v, %d and %d files", listed, f.stored(t), f.onDisk(t, files.KindRemovedSticker))
	}
}

// Nobody asked for it to be deleted for good, so whatever comes first, its picture is there.
func TestStickerModeration_NeverLosesAPictureByItself(t *testing.T) {
	for range 20 {
		f := newTakedownFixture(t, nil)
		f.User("ben")
		sticker, _, report := f.takenDown(t, 1)
		ctx := context.Background()
		var wg sync.WaitGroup
		for i := range 8 {
			wg.Go(func() {
				var err error
				if i%2 == 0 {
					err = f.moderation.Restore(ctx, sticker.ID, "ada")
				} else {
					err = f.moderation.RemoveReported(ctx, report, "ben")
				}
				if err != nil && !errors.Is(err, pkg.ErrNotFound) {
					t.Error(err)
				}
			})
		}
		wg.Wait()
		var url string
		var purged bool
		if err := f.DB.QueryRow(`SELECT file_url, purged_at IS NOT NULL FROM sticker_files`).Scan(&url, &purged); err != nil {
			t.Fatal(err)
		}
		if n := f.stored(t) + f.onDisk(t, files.KindRemovedSticker); purged || !f.opens(t, url) || n != 1 {
			t.Fatalf("purged %v, %d files, at %s", purged, n, url)
		}
	}
}

func TestOrphanWalk_KeepsRemovedStickersUntilTheyAreDeletedForGood(t *testing.T) {
	f := newTakedownFixture(t, &testutil.MockFileDeleter{})
	kept, _, _ := f.takenDown(t, 1)
	purged, _, _ := f.takenDown(t, 2)
	// This disk deletes nothing: both old files are left, and the picture of the one deleted for good.
	if err := f.moderation.Purge(t.Context(), purged.ID, "ada"); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-48 * time.Hour)
	for _, kind := range []files.Kind{files.KindSticker, files.KindRemovedSticker} {
		paths, err := filepath.Glob(filepath.Join(f.dir, string(kind), "*", "*"))
		if err != nil || len(paths) != 2 {
			t.Fatalf("%s: %v, %v", kind, paths, err)
		}
		for _, path := range paths {
			if err := os.Chtimes(path, old, old); err != nil {
				t.Fatal(err)
			}
		}
	}
	(&cleanupService{db: f.DB, uploadDir: f.dir}).walkOrphans(t.Context(), &runStats{})
	listed := f.removed(t)
	if f.stored(t) != 0 || f.onDisk(t, files.KindRemovedSticker) != 1 || len(listed) != 1 || listed[0].ID != kept.ID || !f.opens(t, listed[0].FileURL) {
		t.Fatalf("%d and %d files, listed %+v", f.stored(t), f.onDisk(t, files.KindRemovedSticker), listed)
	}
}

// Admins who put it back, delete it and remove it all at once leave one state, with the files that belong to it.
func TestStickerModeration_AtTheSameMomentLeavesNoStrayFile(t *testing.T) {
	for range 8 {
		f := newTakedownFixture(t, nil)
		sticker, _, report := f.takenDown(t, 1)
		ctx := context.Background()
		var wg sync.WaitGroup
		for _, act := range []func() error{
			func() error { return f.moderation.Restore(ctx, sticker.ID, "ada") },
			func() error { return f.moderation.Restore(ctx, sticker.ID, "ada") },
			func() error { return f.moderation.Purge(ctx, sticker.ID, "ada") },
			func() error { return f.moderation.RemoveReported(ctx, report, "ada") },
		} {
			wg.Go(func() {
				if err := act(); err != nil && !errors.Is(err, pkg.ErrNotFound) && !errors.Is(err, pkg.ErrConflict) {
					t.Error(err)
				}
			})
		}
		wg.Wait()
		var url string
		var removed, purged bool
		if err := f.DB.QueryRow(`SELECT file_url, removed_at IS NOT NULL, purged_at IS NOT NULL FROM sticker_files`).Scan(&url, &removed, &purged); err != nil {
			t.Fatal(err)
		}
		if f.opens(t, url) == purged || (purged && !removed) || (!purged && removed != strings.Contains(url, "/removed-stickers/")) {
			t.Fatalf("removed %v, purged %v, at %s", removed, purged, url)
		}
		if n := f.stored(t) + f.onDisk(t, files.KindRemovedSticker); (n == 0) != purged || n > 1 {
			t.Fatalf("%d files for one sticker, purged %v", n, purged)
		}
	}
}

func TestStickerSweep_KeepsWhatAnOpenReportShows(t *testing.T) {
	f := newTakedownFixture(t, nil)
	ctx := t.Context()
	svc := &cleanupService{db: f.DB, stickers: repository.NewSQLiteStickerRepo(f.DB, 0), uploadDir: f.dir}
	reports := map[models.ReportStatus]string{}
	ids := map[models.ReportStatus]string{}
	for i, status := range []models.ReportStatus{models.ReportStatusPending, models.ReportStatusReviewed, models.ReportStatusResolved, models.ReportStatusDismissed} {
		sticker := f.upload(t, "alice", i+1)
		ids[status] = sticker.ID
		msg := f.sendInDM(t, "alice", sticker.ID)
		reports[status] = f.report(t, "bob", "alice", models.CreateReportRequest{DMMessageID: msg.ID})
		if err := f.dms.DeleteMessageAsModerator(ctx, msg.ID); err != nil {
			t.Fatal(err)
		}
		if err := f.reports.UpdateReportStatus(ctx, reports[status], status, "ada"); err != nil {
			t.Fatal(err)
		}
	}
	// The block is kept.
	blocked := f.upload(t, "alice", 8)
	f.takeDown(t, blocked.ID)
	if err := f.stickers.Unsave(ctx, "alice", append(slices.Collect(maps.Values(ids)), blocked.ID)...); err != nil {
		t.Fatal(err)
	}
	f.exec(t, `UPDATE sticker_files SET created_at = '2020-01-01 00:00:00'`)
	var st runStats
	svc.dropUnusedStickers(ctx, &st)
	if st.stickersDropped != 2 {
		t.Fatalf("dropped %d", st.stickersDropped)
	}
	for status, open := range map[models.ReportStatus]bool{
		models.ReportStatusPending: true, models.ReportStatusReviewed: true, models.ReportStatusResolved: false, models.ReportStatusDismissed: false,
	} {
		row := f.listed(t, reports[status])
		if (row.Sticker != nil) != open || row.Status != status || *row.MessageExcerpt != models.StickerText {
			t.Errorf("%s: %+v, sticker %+v", status, row.Report, row.Sticker)
		}
	}
	if f.count(t, `SELECT count(*) FROM sticker_files WHERE id = ?`, blocked.ID) != 1 {
		t.Error("the block was swept")
	}
}

// What an admin can do short of removing the sticker leaves everybody's stickers and quota as they were.
func TestStickerReport_OtherAnswersLeaveTheStickerAlone(t *testing.T) {
	for name, act := range map[string]func(f *takedownFixture, report string) error{
		"delete the message": func(f *takedownFixture, report string) error {
			return NewReportModerationService(repository.NewSQLiteReportRepo(f.DB), f.messages, f.dms, nil, nil).DeleteReportedMessage(context.Background(), report, "ada")
		},
		"dismiss": func(f *takedownFixture, report string) error {
			return f.reports.UpdateReportStatus(context.Background(), report, models.ReportStatusDismissed, "ada")
		},
		"ban":                     func(f *takedownFixture, _ string) error { return f.ban(false) },
		"ban and delete messages": func(f *takedownFixture, _ string) error { return f.ban(true) },
	} {
		t.Run(name, func(t *testing.T) {
			f := newTakedownFixture(t, nil)
			sticker := f.upload(t, "alice", 1)
			f.upload(t, "bob", 1)
			f.groupMessage(t, "gm", sticker.ID)
			f.sendInChannel(t, "alice", sticker.ID)
			report := f.report(t, "bob", "alice", models.CreateReportRequest{DMMessageID: f.sendInDM(t, "alice", sticker.ID).ID})
			if err := act(f, report); err != nil {
				t.Fatal(err)
			}
			for _, user := range []string{"alice", "bob"} {
				library, err := f.stickers.List(t.Context(), user)
				if err != nil || len(library.Stickers) != 1 || len(library.Packs[0].StickerIDs) != 1 {
					t.Errorf("%s has %+v, %v", user, library, err)
				}
			}
			f.checkLedger(t)
			if f.stored(t) != 1 {
				t.Errorf("%d files", f.stored(t))
			}
			f.sendInDM(t, "bob", sticker.ID)
		})
	}
}

// ban is the database half of a platform ban.
func (f *takedownFixture) ban(deleteMessages bool) error {
	users := repository.NewSQLiteUserRepo(f.DB)
	if err := users.PlatformBan(context.Background(), "alice", "spam", "ada"); err != nil || !deleteMessages {
		return err
	}
	_, err := users.DeleteAllMessagesByUser(context.Background(), "alice")
	return err
}
