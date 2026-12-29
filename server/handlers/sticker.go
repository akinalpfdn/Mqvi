package handlers

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
)

// StickerHandler serves the stickers a user saved and the packs that group them.
type StickerHandler struct {
	stickers services.StickerService
	uploads  *ratelimit.MessageRateLimiter
	changes  *ratelimit.MessageRateLimiter
}

func NewStickerHandler(stickers services.StickerService, uploads, changes *ratelimit.MessageRateLimiter) *StickerHandler {
	return &StickerHandler{stickers: stickers, uploads: uploads, changes: changes}
}

// maxStickerJSON holds a list of every sticker a user can have.
const maxStickerJSON = models.MaxStickersPerUser * 64

func stickerUser(w http.ResponseWriter, r *http.Request) string {
	user, _ := r.Context().Value(ctxkeys.User).(*models.User)
	if user == nil {
		pkg.Error(w, pkg.ErrUnauthorized)
		return ""
	}
	return user.ID
}

// change runs a pack change with a JSON body in out (nil for none) and answers what it returns.
func (h *StickerHandler) change(w http.ResponseWriter, r *http.Request, out any, status int, run func(userID string) (models.StickerChange, error)) {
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

// List handles GET /api/stickers, or with ?since= only what changed after a revision.
func (h *StickerHandler) List(w http.ResponseWriter, r *http.Request) {
	userID := stickerUser(w, r)
	if userID == "" {
		return
	}
	since := int64(0)
	if raw := r.URL.Query().Get("since"); raw != "" {
		revision, err := strconv.ParseInt(raw, 10, 64)
		if err != nil {
			pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid since")
			return
		}
		since = revision
	}
	library, err := h.stickers.List(r.Context(), userID, since)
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
	h.change(w, r, &req, http.StatusCreated, func(userID string) (models.StickerChange, error) {
		return h.stickers.CreatePack(r.Context(), userID, req.Name)
	})
}

// RenamePack handles PATCH /api/stickers/packs/{packId}
func (h *StickerHandler) RenamePack(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	h.change(w, r, &req, http.StatusOK, func(userID string) (models.StickerChange, error) {
		return h.stickers.RenamePack(r.Context(), userID, r.PathValue("packId"), req.Name)
	})
}

// DeletePack handles DELETE /api/stickers/packs/{packId}
func (h *StickerHandler) DeletePack(w http.ResponseWriter, r *http.Request) {
	h.change(w, r, nil, http.StatusOK, func(userID string) (models.StickerChange, error) {
		return h.stickers.DeletePack(r.Context(), userID, r.PathValue("packId"))
	})
}

type stickerIDs struct {
	IDs []string `json:"ids"`
}

// OrderPacks handles PUT /api/stickers/order
func (h *StickerHandler) OrderPacks(w http.ResponseWriter, r *http.Request) {
	var req stickerIDs
	h.change(w, r, &req, http.StatusOK, func(userID string) (models.StickerChange, error) {
		return h.stickers.OrderPacks(r.Context(), userID, req.IDs)
	})
}

// OrderStickers handles PUT /api/stickers/packs/{packId}/order
func (h *StickerHandler) OrderStickers(w http.ResponseWriter, r *http.Request) {
	var req stickerIDs
	h.change(w, r, &req, http.StatusOK, func(userID string) (models.StickerChange, error) {
		return h.stickers.OrderStickers(r.Context(), userID, r.PathValue("packId"), req.IDs)
	})
}

// Unsave handles POST /api/stickers/remove
func (h *StickerHandler) Unsave(w http.ResponseWriter, r *http.Request) {
	var req stickerIDs
	h.change(w, r, &req, http.StatusOK, func(userID string) (models.StickerChange, error) {
		return h.stickers.Unsave(r.Context(), userID, req.IDs)
	})
}

// AddToPack handles POST /api/stickers/packs/{packId}/stickers
func (h *StickerHandler) AddToPack(w http.ResponseWriter, r *http.Request) {
	var req stickerIDs
	h.change(w, r, &req, http.StatusOK, func(userID string) (models.StickerChange, error) {
		return h.stickers.AddToPack(r.Context(), userID, r.PathValue("packId"), req.IDs)
	})
}

// TakeFromPack handles POST /api/stickers/packs/{packId}/stickers/remove
func (h *StickerHandler) TakeFromPack(w http.ResponseWriter, r *http.Request) {
	var req stickerIDs
	h.change(w, r, &req, http.StatusOK, func(userID string) (models.StickerChange, error) {
		return h.stickers.TakeFromPack(r.Context(), userID, r.PathValue("packId"), req.IDs)
	})
}

// Upload handles POST /api/stickers with a multipart part named "file", and the pack to put it into in "pack_id" if any.
func (h *StickerHandler) Upload(w http.ResponseWriter, r *http.Request) {
	h.upload(w, r, func(userID string, picture io.Reader) (any, error) {
		return h.stickers.Upload(r.Context(), userID, r.FormValue("pack_id"), picture)
	})
}

// UploadToSend handles POST /api/stickers/outgoing, the same for a sticker that is sent and not saved.
func (h *StickerHandler) UploadToSend(w http.ResponseWriter, r *http.Request) {
	h.upload(w, r, func(userID string, picture io.Reader) (any, error) {
		return h.stickers.UploadToSend(r.Context(), userID, picture)
	})
}

func (h *StickerHandler) upload(w http.ResponseWriter, r *http.Request, take func(userID string, picture io.Reader) (any, error)) {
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

	taken, err := take(userID, file)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusCreated, taken)
}

// Save handles POST /api/stickers/saved: the sticker of a received message.
func (h *StickerHandler) Save(w http.ResponseWriter, r *http.Request) {
	var req models.StickerSource
	h.change(w, r, &req, http.StatusCreated, func(userID string) (models.StickerChange, error) {
		return h.stickers.SaveFromMessage(r.Context(), userID, req)
	})
}
