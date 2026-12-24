package handlers

import (
	"context"
	"encoding/json"
	"log"
	"mime/multipart"
	"net/http"
	"strconv"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
)

const maxReportUploadFiles = 4

// ReportHandler handles user reporting.
// Supports both JSON (text only) and multipart (text + evidence files).
type ReportHandler struct {
	service             services.ReportService
	reportUploadService services.ReportUploadService
	storageService      services.StorageService
	maxUploadSize       int64
	urlSigner           services.FileURLSigner
	// Every report emails all platform admins; without a limiter one user could
	// turn a target's message history into an inbox flood.
	limiter *ratelimit.MessageRateLimiter
}

func NewReportHandler(
	service services.ReportService,
	reportUploadService services.ReportUploadService,
	storageService services.StorageService,
	maxUploadSize int64,
	limiter *ratelimit.MessageRateLimiter,
	urlSigner services.FileURLSigner,
) *ReportHandler {
	return &ReportHandler{
		service:             service,
		reportUploadService: reportUploadService,
		storageService:      storageService,
		maxUploadSize:       maxUploadSize,
		limiter:             limiter,
		urlSigner:           urlSigner,
	}
}

// CreateReport -- POST /api/users/{userId}/report
// JSON body: { "reason": "spam|...", "description": "..." }
// Multipart: reason + description fields + optional image files
func (h *ReportHandler) CreateReport(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}

	targetID := r.PathValue("userId")
	if targetID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "userId is required")
		return
	}

	if h.limiter != nil && !h.limiter.Allow(user.ID) {
		retryAfter := h.limiter.CooldownSeconds(user.ID)
		w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many reports, try again later")
		return
	}
	// Only a report actually filed counts; an invalid or duplicate one gives its slot back.
	filed := false
	defer func() {
		if h.limiter != nil && !filed {
			h.limiter.Refund(user.ID)
		}
	}()

	var req models.CreateReportRequest
	contentType := r.Header.Get("Content-Type")

	if isMultipart(contentType) {
		limitMultipartBody(w, r, h.maxUploadSize, maxReportUploadFiles)
		if err := r.ParseMultipartForm(h.maxUploadSize); err != nil {
			pkg.ErrorWithMessage(w, http.StatusBadRequest, "failed to parse multipart form")
			return
		}
		if len(r.MultipartForm.File["files"]) > maxReportUploadFiles {
			pkg.ErrorWithMessage(w, http.StatusBadRequest, "too many files")
			return
		}
		req.Reason = r.FormValue("reason")
		req.Description = r.FormValue("description")
		req.MessageID = r.FormValue("message_id")
		req.GroupDMMessageID = r.FormValue("group_dm_message_id")
		req.GroupMembershipID = r.FormValue("group_membership_id")
		req.DMMessageID = r.FormValue("dm_message_id")
		req.VoiceMessageID = r.FormValue("voice_message_id")
		req.MessageExcerpt = r.FormValue("message_excerpt")
	} else {
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
			return
		}
	}

	report, err := h.service.CreateReport(r.Context(), user.ID, targetID, &req)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	filed = true

	// Null protection -- return [] instead of null in JSON
	report.Attachments = []models.ReportAttachment{}

	// File uploads are optional -- upload failures don't block report creation
	if isMultipart(contentType) && r.MultipartForm != nil {
		files := r.MultipartForm.File["files"]

		var totalSize int64
		for _, fh := range files {
			totalSize += fh.Size
		}
		if totalSize > 0 {
			if err := h.storageService.Reserve(r.Context(), user.ID, totalSize); err != nil {
				// Quota exceeded — still return the report, just without attachments
				for i := range report.Attachments {
					report.Attachments[i].FileURL = h.urlSigner.SignURL(report.Attachments[i].FileURL)
				}
				pkg.JSON(w, http.StatusCreated, report)
				return
			}
		}

		attachments, uploadedBytes := uploadBestEffort(
			r.Context(), files,
			func(ctx context.Context, file multipart.File, fh *multipart.FileHeader) (*models.ReportAttachment, error) {
				return h.reportUploadService.Upload(ctx, report.ID, file, fh)
			},
			func(a *models.ReportAttachment) int64 { return models.StoredBytes(a.FileSize, nil) },
			func(filename string, err error) {
				// %q, not %s: the filename comes from the client and a decoded filename* can carry a
				// newline, which would let a reporter forge whole log lines.
				log.Printf("[report] skipped evidence %q for report %s: %v", filename, report.ID, err)
			},
		)
		report.Attachments = append(report.Attachments, attachments...)

		releaseQuota(r.Context(), h.storageService, "report", user.ID, totalSize-uploadedBytes)
	}

	for i := range report.Attachments {
		report.Attachments[i].FileURL = h.urlSigner.SignURL(report.Attachments[i].FileURL)
	}
	pkg.JSON(w, http.StatusCreated, report)
}
