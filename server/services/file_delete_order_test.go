package services

import (
	"context"
	"errors"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/ws"
)

// A file may only go once nothing points to it: a row that outlives its file is broken for good.

var errDiskFull = errors.New("disk full")

type deletingUploads struct {
	UploadPipeline
	deleted []string
}

func (d *deletingUploads) DeleteFromURL(url string) { d.deleted = append(d.deleted, url) }

type soundsThatStay struct {
	repository.SoundboardRepository
}

func (soundsThatStay) GetByID(_ context.Context, id string) (*models.SoundboardSound, error) {
	return &models.SoundboardSound{ID: id, ServerID: "srv", FileURL: "/api/files/soundboard/srv/a.mp3"}, nil
}
func (soundsThatStay) Delete(context.Context, string) error { return errDiskFull }

func TestDeleteSound_ShouldKeepTheFileWhenTheSoundCouldNotBeDeleted(t *testing.T) {
	uploads := &deletingUploads{}
	svc := &soundboardService{repo: soundsThatStay{}, pipeline: uploads, storageService: &testutil.MockStorageService{}}

	if err := svc.Delete(context.Background(), "srv", "a"); !errors.Is(err, errDiskFull) {
		t.Fatalf("got %v", err)
	}
	if len(uploads.deleted) != 0 {
		t.Fatalf("deleted %v of a sound that is still there", uploads.deleted)
	}
}

type ticketsThatStay struct {
	repository.FeedbackRepository
	deleteErr, readErr error
}

func (ticketsThatStay) GetTicketByID(_ context.Context, id string) (*models.FeedbackTicketWithUser, error) {
	return &models.FeedbackTicketWithUser{FeedbackTicket: models.FeedbackTicket{ID: id, UserID: "u1"}}, nil
}
func (r ticketsThatStay) GetAttachmentsByTicketID(context.Context, string) ([]models.FeedbackAttachment, error) {
	size := int64(10)
	return []models.FeedbackAttachment{{FileURL: "/api/files/feedback/t/a.png", FileSize: &size}}, r.readErr
}
func (r ticketsThatStay) DeleteTicket(context.Context, string) error { return r.deleteErr }

func TestDeleteFeedback_ShouldKeepFilesAndQuotaWhenTheTicketCouldNotBeDeleted(t *testing.T) {
	for name, tc := range map[string]struct {
		repo ticketsThatStay
		want error
		gone int
	}{
		"deleted":                {ticketsThatStay{}, nil, 1},
		"delete fails":           {ticketsThatStay{deleteErr: errDiskFull}, errDiskFull, 0},
		"files cannot be listed": {ticketsThatStay{readErr: errDiskFull}, errDiskFull, 0},
	} {
		t.Run(name, func(t *testing.T) {
			var deleted []string
			var released int64
			svc := NewFeedbackService(tc.repo, nil, &testutil.MockFileDeleter{DeleteFromURLFn: func(url string) { deleted = append(deleted, url) }},
				&testutil.MockStorageService{ReleaseFn: func(_ context.Context, _ string, n int64) error { released += n; return nil }}, nil)

			if err := svc.DeleteTicket(context.Background(), "t", "u1"); !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
			if len(deleted) != tc.gone || released != int64(10*tc.gone) {
				t.Fatalf("deleted %v and released %d", deleted, released)
			}
		})
	}
}

// Two requests can both have read the sound before either deletes it. One file gives its bytes back once.
func TestDeleteSound_ShouldReleaseTheQuotaOnceWhenAskedTwice(t *testing.T) {
	f := seedSaves(t)
	var released int64
	service := func(hook *betweenReadAndWrite) *soundboardService {
		return &soundboardService{repo: hookedSounds{repository.NewSQLiteSoundboardRepo(f.DB), hook}, pipeline: &deletingUploads{},
			hub:            savesHub{heard: func(ws.Event) {}},
			storageService: &testutil.MockStorageService{ReleaseFn: func(ctx context.Context, _ string, n int64) error { released += n; return ctx.Err() }}}
	}
	twin := &betweenReadAndWrite{then: func() {
		if err := service(nil).Delete(context.Background(), "srv", "snd"); err != nil {
			t.Errorf("the first to finish: %v", err)
		}
	}}

	if err := service(twin).Delete(context.Background(), "srv", "snd"); !errors.Is(err, pkg.ErrNotFound) {
		t.Fatalf("got %v, want ErrNotFound", err)
	}

	if released != 1 {
		t.Fatalf("released %d bytes of a 1 byte file", released)
	}
}
