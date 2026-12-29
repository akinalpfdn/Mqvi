package handlers

import (
	"context"
	"net/http"

	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/services"
)

// StickerModerationHandler serves what a platform admin does to a reported sticker. Its routes ask for an admin.
type StickerModerationHandler struct {
	stickers services.StickerModerationService
}

func NewStickerModerationHandler(stickers services.StickerModerationService) *StickerModerationHandler {
	return &StickerModerationHandler{stickers: stickers}
}

// Usage handles GET /api/admin/reports/{id}/sticker: what a removal would reach.
func (h *StickerModerationHandler) Usage(w http.ResponseWriter, r *http.Request) {
	usage, err := h.stickers.ReportedUsage(r.Context(), r.PathValue("id"))
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, usage)
}

// Remove handles DELETE /api/admin/reports/{id}/sticker.
func (h *StickerModerationHandler) Remove(w http.ResponseWriter, r *http.Request) {
	h.act(w, r, h.stickers.RemoveReported, "sticker removed")
}

// Removed handles GET /api/admin/stickers/removed?limit=&offset=
func (h *StickerModerationHandler) Removed(w http.ResponseWriter, r *http.Request) {
	limit, offset := parsePagination(r)
	stickers, total, err := h.stickers.ListRemoved(r.Context(), limit, offset)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, map[string]any{"stickers": stickers, "total": total})
}

// Restore handles POST /api/admin/stickers/{id}/restore: back into the messages that have it.
func (h *StickerModerationHandler) Restore(w http.ResponseWriter, r *http.Request) {
	h.act(w, r, h.stickers.Restore, "sticker restored")
}

// Purge handles DELETE /api/admin/stickers/{id}: a removed sticker's picture is deleted for good.
func (h *StickerModerationHandler) Purge(w http.ResponseWriter, r *http.Request) {
	h.act(w, r, h.stickers.Purge, "sticker deleted")
}

func (h *StickerModerationHandler) act(w http.ResponseWriter, r *http.Request, act func(ctx context.Context, id, adminID string) error, done string) {
	adminID := stickerUser(w, r)
	if adminID == "" {
		return
	}
	if err := act(r.Context(), r.PathValue("id"), adminID); err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, map[string]string{"message": done})
}
