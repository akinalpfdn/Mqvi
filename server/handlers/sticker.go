package handlers

import (
	"encoding/json"
	"net/http"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
)

// StickerHandler serves a user's own sticker packs.
type StickerHandler struct {
	stickers services.StickerService
	uploads  *ratelimit.MessageRateLimiter
	changes  *ratelimit.MessageRateLimiter
}

func NewStickerHandler(stickers services.StickerService, uploads, changes *ratelimit.MessageRateLimiter) *StickerHandler {
	return &StickerHandler{stickers: stickers, uploads: uploads, changes: changes}
}

// maxStickerJSON holds an order of every sticker a pack can have.
const maxStickerJSON = 16 << 10

func stickerUser(w http.ResponseWriter, r *http.Request) string {
	user, _ := r.Context().Value(ctxkeys.User).(*models.User)
	if user == nil {
		pkg.Error(w, pkg.ErrUnauthorized)
		return ""
	}
	return user.ID
}

// change runs a pack change with a JSON body in out (nil for none) and answers what it returns.
func (h *StickerHandler) change(w http.ResponseWriter, r *http.Request, out any, status int, run func(userID string) (any, error)) {
	userID := stickerUser(w, r)
	if userID == "" || rateLimited(w, h.changes, userID) {
		return
	}
	if out != nil {
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxStickerJSON)).Decode(out); err != nil {
			pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
			return
		}
	}
	data, err := run(userID)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, status, data)
}

// List handles GET /api/stickers
func (h *StickerHandler) List(w http.ResponseWriter, r *http.Request) {
	userID := stickerUser(w, r)
	if userID == "" {
		return
	}
	library, err := h.stickers.List(r.Context(), userID)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, library)
}

// CreatePack handles POST /api/stickers/packs
func (h *StickerHandler) CreatePack(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	h.change(w, r, &req, http.StatusCreated, func(userID string) (any, error) {
		return h.stickers.CreatePack(r.Context(), userID, req.Name)
	})
}

// RenamePack handles PATCH /api/stickers/packs/{packId}
func (h *StickerHandler) RenamePack(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	h.change(w, r, &req, http.StatusOK, func(userID string) (any, error) {
		return nil, h.stickers.RenamePack(r.Context(), userID, r.PathValue("packId"), req.Name)
	})
}

// DeletePack handles DELETE /api/stickers/packs/{packId}
func (h *StickerHandler) DeletePack(w http.ResponseWriter, r *http.Request) {
	h.change(w, r, nil, http.StatusOK, func(userID string) (any, error) {
		return nil, h.stickers.DeletePack(r.Context(), userID, r.PathValue("packId"))
	})
}

type stickerOrder struct {
	IDs []string `json:"ids"`
}

// OrderPacks handles PUT /api/stickers/order
func (h *StickerHandler) OrderPacks(w http.ResponseWriter, r *http.Request) {
	var req stickerOrder
	h.change(w, r, &req, http.StatusOK, func(userID string) (any, error) {
		return nil, h.stickers.OrderPacks(r.Context(), userID, req.IDs)
	})
}

// OrderStickers handles PUT /api/stickers/packs/{packId}/order
func (h *StickerHandler) OrderStickers(w http.ResponseWriter, r *http.Request) {
	var req stickerOrder
	h.change(w, r, &req, http.StatusOK, func(userID string) (any, error) {
		return nil, h.stickers.OrderStickers(r.Context(), userID, r.PathValue("packId"), req.IDs)
	})
}

// Upload handles POST /api/stickers/packs/{packId}/stickers with one multipart part named "file".
func (h *StickerHandler) Upload(w http.ResponseWriter, r *http.Request) {
	userID := stickerUser(w, r)
	if userID == "" || rateLimited(w, h.uploads, userID) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, models.MaxAnimatedStickerBytes+multipartOverheadBytes)
	if err := r.ParseMultipartForm(2 << 20); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid multipart form")
		return
	}
	defer r.MultipartForm.RemoveAll()
	file, _, err := r.FormFile("file")
	if err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "file is required")
		return
	}
	defer file.Close()

	sticker, err := h.stickers.Upload(r.Context(), userID, r.PathValue("packId"), file)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusCreated, sticker)
}

// Save handles POST /api/stickers/packs/{packId}/saved: the sticker of a received message.
func (h *StickerHandler) Save(w http.ResponseWriter, r *http.Request) {
	var req models.StickerSource
	h.change(w, r, &req, http.StatusCreated, func(userID string) (any, error) {
		return h.stickers.SaveFromMessage(r.Context(), userID, r.PathValue("packId"), req)
	})
}

// Move handles POST /api/stickers/packs/{packId}/stickers/{stickerId}/move
func (h *StickerHandler) Move(w http.ResponseWriter, r *http.Request) {
	var req struct {
		PackID string `json:"pack_id"`
	}
	h.change(w, r, &req, http.StatusOK, func(userID string) (any, error) {
		return nil, h.stickers.MoveSticker(r.Context(), userID, r.PathValue("packId"), req.PackID, r.PathValue("stickerId"))
	})
}

// Remove handles DELETE /api/stickers/packs/{packId}/stickers/{stickerId}
func (h *StickerHandler) Remove(w http.ResponseWriter, r *http.Request) {
	h.change(w, r, nil, http.StatusOK, func(userID string) (any, error) {
		return nil, h.stickers.RemoveSticker(r.Context(), userID, r.PathValue("packId"), r.PathValue("stickerId"))
	})
}
