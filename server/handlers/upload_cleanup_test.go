package handlers

import (
	"context"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil"
)

// A client that hung up mid-upload is the usual cause of an upload failing. Giving the reserved bytes back must not run
// on that cancelled context, or it fails too and the sender stays charged for files nobody stored.

type failingUpload struct{}

func (failingUpload) Upload(context.Context, string, multipart.File, *multipart.FileHeader, bool, *services.ThumbnailUpload) (*models.Attachment, error) {
	return nil, context.Canceled
}

type failingDMUpload struct{}

func (failingDMUpload) Upload(context.Context, string, multipart.File, *multipart.FileHeader, bool, *services.ThumbnailUpload) (*models.DMAttachment, error) {
	return nil, context.Canceled
}

// contextLedger refuses a release on an ended context, as the database would.
type contextLedger struct{ quotaLedger }

func (q *contextLedger) storage() *testutil.MockStorageService {
	storage := q.quotaLedger.storage()
	storage.ReleaseFn = func(ctx context.Context, _ string, b int64) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		q.released += b
		return nil
	}
	return storage
}

func TestUploadFailure_GivesTheReservationBackAfterTheClientHungUp(t *testing.T) {
	send := map[string]func(ledger *contextLedger, w http.ResponseWriter, r *http.Request){
		"channel": func(ledger *contextLedger, w http.ResponseWriter, r *http.Request) {
			NewMessageHandler(&repeatMessageService{}, failingUpload{}, ledger.storage(), 10<<20, nil).Create(w, r)
		},
		"dm": func(ledger *contextLedger, w http.ResponseWriter, r *http.Request) {
			NewDMHandler(&repeatDMService{}, failingDMUpload{}, ledger.storage(), 10<<20, nil, nil, nil).SendMessage(w, r)
		},
	}
	for name, handle := range send {
		t.Run(name, func(t *testing.T) {
			ledger := &contextLedger{}
			req := multipartSend(t, "/api/send", "nonce-0001")
			ctx, cancel := context.WithCancel(req.Context())
			cancel()
			rec := httptest.NewRecorder()

			handle(ledger, rec, req.WithContext(ctx))

			if rec.Code < http.StatusBadRequest {
				t.Fatalf("status %d; a failed upload is not a sent message", rec.Code)
			}
			if ledger.reserved == 0 || ledger.released != ledger.reserved {
				t.Fatalf("reserved %d, released %d; the reservation must come back", ledger.reserved, ledger.released)
			}
		})
	}
}

// An empty file is a file: dropped, its message would arrive without it and nobody would know.
func TestSend_StoresAnEmptyFile(t *testing.T) {
	channelUpload, dmUpload := &countingUpload{}, &countingDMUpload{}
	ledger := &quotaLedger{}

	NewMessageHandler(&repeatMessageService{}, channelUpload, ledger.storage(), 10<<20, nil).
		Create(httptest.NewRecorder(), multipartSendOf(t, "/api/send", "nonce-0001", ""))
	NewDMHandler(&repeatDMService{}, dmUpload, ledger.storage(), 10<<20, nil, nil, nil).
		SendMessage(httptest.NewRecorder(), multipartSendOf(t, "/api/send", "nonce-0001", ""))

	if channelUpload.uploads != 1 || dmUpload.uploads != 1 {
		t.Fatalf("stored %d channel and %d dm files, want one each", channelUpload.uploads, dmUpload.uploads)
	}
}
