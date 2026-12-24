package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
)

const (
	discoveryDefaultLimit = 24
	discoveryMaxLimit     = 48
)

// DiscoveryHandler serves the public server directory (browse/search), joining, and reporting.
type DiscoveryHandler struct {
	discoveryService services.DiscoveryService
	serverService    services.ServerService
	reportService    services.ReportService
	reportUpload     services.ServerReportUploadService
	storageService   services.StorageService
	urlSigner        services.FileURLSigner
	maxUploadSize    int64
	limiter          *ratelimit.MessageRateLimiter
	// Reports email every platform admin; they get their own, much smaller budget.
	reportLimiter *ratelimit.MessageRateLimiter
}

func NewDiscoveryHandler(
	discoveryService services.DiscoveryService,
	serverService services.ServerService,
	reportService services.ReportService,
	reportUpload services.ServerReportUploadService,
	storageService services.StorageService,
	urlSigner services.FileURLSigner,
	maxUploadSize int64,
	limiter *ratelimit.MessageRateLimiter,
	reportLimiter *ratelimit.MessageRateLimiter,
) *DiscoveryHandler {
	return &DiscoveryHandler{
		discoveryService: discoveryService,
		serverService:    serverService,
		reportService:    reportService,
		reportUpload:     reportUpload,
		storageService:   storageService,
		urlSigner:        urlSigner,
		maxUploadSize:    maxUploadSize,
		limiter:          limiter,
		reportLimiter:    reportLimiter,
	}
}

// rateLimited writes a 429 (with Retry-After) and returns true when the user is over budget.
func (h *DiscoveryHandler) rateLimited(w http.ResponseWriter, limiter *ratelimit.MessageRateLimiter, userID string) bool {
	if limiter != nil && !limiter.Allow(userID) {
		w.Header().Set("Retry-After", fmt.Sprintf("%d", limiter.CooldownSeconds(userID)))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many requests, slow down")
		return true
	}
	return false
}

// ListPublicServers -- GET /api/discovery/servers?q=&category=&featured=&page=&limit=
func (h *DiscoveryHandler) ListPublicServers(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}
	if h.rateLimited(w, h.limiter, user.ID) {
		return
	}

	q := r.URL.Query()
	limit := parseDiscoveryInt(q.Get("limit"), discoveryDefaultLimit, discoveryMaxLimit)
	page := parseDiscoveryInt(q.Get("page"), 1, 1<<20)

	category := strings.TrimSpace(q.Get("category"))
	if category != "" && !models.ValidServerCategories[category] {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid category")
		return
	}

	params := models.PublicServerListParams{
		RequestingUserID: user.ID,
		Category:         category,
		Search:           q.Get("q"),
		FeaturedOnly:     q.Get("featured") == "true",
		ExcludeFeatured:  q.Get("exclude_featured") == "true",
		Limit:            limit,
		Offset:           (page - 1) * limit,
	}

	res, err := h.discoveryService.ListPublicServers(r.Context(), params)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, res)
}

// GetPublicServer -- GET /api/discovery/servers/{id}
func (h *DiscoveryHandler) GetPublicServer(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}
	serverID := r.PathValue("id")
	if serverID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "server id is required")
		return
	}
	item, err := h.discoveryService.GetPublicServer(r.Context(), serverID, user.ID)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, item)
}

// JoinPublicServer -- POST /api/discovery/servers/{id}/join
func (h *DiscoveryHandler) JoinPublicServer(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}
	if h.rateLimited(w, h.limiter, user.ID) {
		return
	}
	serverID := r.PathValue("id")
	if serverID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "server id is required")
		return
	}

	result, err := h.serverService.JoinPublicServer(r.Context(), user.ID, serverID)
	if err != nil {
		pkg.Error(w, err)
		return
	}

	// Pending → an approval request was created; no membership yet.
	if result.Pending {
		pkg.JSON(w, http.StatusOK, map[string]any{"pending": true})
		return
	}
	pkg.JSON(w, http.StatusOK, map[string]any{"pending": false, "server": result.Server})
}

// ReportServer -- POST /api/discovery/servers/{id}/report
func (h *DiscoveryHandler) ReportServer(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}
	if h.rateLimited(w, h.reportLimiter, user.ID) {
		return
	}
	// Only a report actually filed counts; an invalid or duplicate one gives its slot back.
	filed := false
	defer func() {
		if h.reportLimiter != nil && !filed {
			h.reportLimiter.Refund(user.ID)
		}
	}()
	serverID := r.PathValue("id")
	if serverID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "server id is required")
		return
	}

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
	} else {
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
			return
		}
	}

	report, err := h.reportService.CreateServerReport(r.Context(), user.ID, serverID, &req)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	filed = true

	// Evidence uploads are optional and best-effort — a failed upload never blocks the report.
	if isMultipart(contentType) && r.MultipartForm != nil {
		uploadFiles := r.MultipartForm.File["files"]
		var totalSize int64
		for _, fh := range uploadFiles {
			totalSize += fh.Size
		}
		if totalSize > 0 {
			if err := h.storageService.Reserve(r.Context(), user.ID, totalSize); err != nil {
				// Quota exceeded — still accept the report, just without attachments.
				pkg.JSON(w, http.StatusOK, map[string]string{"message": "report submitted"})
				return
			}
		}
		// The attachments are stored but not returned — this endpoint answers with an
		// acknowledgement, not the report.
		_, uploadedBytes := uploadBestEffort(
			r.Context(), uploadFiles,
			func(ctx context.Context, file multipart.File, fh *multipart.FileHeader) (*models.ServerReportAttachment, error) {
				return h.reportUpload.Upload(ctx, report.ID, file, fh)
			},
			func(a *models.ServerReportAttachment) int64 { return models.StoredBytes(a.FileSize, nil) },
			func(filename string, err error) {
				// %q, not %s — see the note on onSkip: the filename is client-controlled.
				log.Printf("[discovery] skipped evidence %q for report %s: %v", filename, report.ID, err)
			},
		)
		releaseQuota(r.Context(), h.storageService, "discovery", user.ID, totalSize-uploadedBytes)
	}

	pkg.JSON(w, http.StatusOK, map[string]string{"message": "report submitted"})
}

// parseDiscoveryInt returns a clamped positive int from a query value, or def if absent/invalid.
func parseDiscoveryInt(s string, def, max int) int {
	if s == "" {
		return def
	}
	n, err := strconv.Atoi(s)
	if err != nil || n < 1 {
		return def
	}
	if n > max {
		return max
	}
	return n
}
