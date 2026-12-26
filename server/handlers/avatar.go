// Package handlers -- AvatarHandler: user avatar, user wallpaper and server icon upload endpoints.
//
// Separate from UploadService because avatar uploads update User/Server records
// directly (no messageID or Attachment record), and only image MIME types are accepted.
package handlers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
)

const avatarMaxSize = services.MaxAvatarBytes

var allowedImageMimes = map[string]bool{
	"image/jpeg": true,
	"image/png":  true,
	"image/gif":  true,
	"image/webp": true,
}

// AvatarHandler handles avatar, wallpaper and icon upload endpoints.
type AvatarHandler struct {
	userRepo      repository.UserRepository
	memberService services.MemberService
	serverService services.ServerService
	locator       *files.Locator
	pipeline      services.UploadPipeline
	urlSigner     services.FileURLSigner
}

func NewAvatarHandler(
	userRepo repository.UserRepository,
	memberService services.MemberService,
	serverService services.ServerService,
	locator *files.Locator,
	pipeline services.UploadPipeline,
	urlSigner services.FileURLSigner,
) *AvatarHandler {
	return &AvatarHandler{
		userRepo:      userRepo,
		memberService: memberService,
		serverService: serverService,
		locator:       locator,
		pipeline:      pipeline,
		urlSigner:     urlSigner,
	}
}

// UploadUserAvatar uploads the current user's avatar.
// Deletes the old avatar file from disk if present.
// POST /api/users/me/avatar (multipart/form-data)
func (h *AvatarHandler) UploadUserAvatar(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}

	fileURL, err := h.processUpload(w, r, files.KindAvatar, user.ID)
	if err != nil {
		pkg.Error(w, err)
		return
	}

	var member *models.MemberWithRoles
	err = h.replaceFile(r.Context(), fileURL, func(ctx context.Context) (*string, error) {
		// Update via MemberService to get WS broadcast for free
		var err error
		member, err = h.memberService.UpdateProfile(ctx, user.ID, &models.UpdateProfileRequest{AvatarURL: &fileURL})
		return user.AvatarURL, err
	})
	if err != nil {
		pkg.Error(w, err)
		return
	}

	// AvatarURL already signed by memberService.UpdateProfile
	pkg.JSON(w, http.StatusOK, member)
}

// UploadUserWallpaper uploads the current user's wallpaper.
// Deletes the old wallpaper file from disk if present.
// POST /api/users/me/wallpaper (multipart/form-data)
func (h *AvatarHandler) UploadUserWallpaper(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}

	fileURL, err := h.processUpload(w, r, files.KindWallpaper, user.ID)
	if err != nil {
		pkg.Error(w, err)
		return
	}

	err = h.replaceFile(r.Context(), fileURL, func(ctx context.Context) (*string, error) {
		return user.WallpaperURL, h.userRepo.UpdateWallpaper(ctx, user.ID, &fileURL)
	})
	if err != nil {
		pkg.Error(w, err)
		return
	}

	pkg.JSON(w, http.StatusOK, map[string]string{"wallpaper_url": h.urlSigner.SignURL(fileURL)})
}

// DeleteUserWallpaper removes the current user's wallpaper (file + DB column).
// DELETE /api/users/me/wallpaper
func (h *AvatarHandler) DeleteUserWallpaper(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}

	err := h.replaceFile(r.Context(), "", func(ctx context.Context) (*string, error) {
		return user.WallpaperURL, h.userRepo.UpdateWallpaper(ctx, user.ID, nil)
	})
	if err != nil {
		pkg.Error(w, err)
		return
	}

	w.WriteHeader(http.StatusNoContent)
}

// UploadServerIcon uploads the server icon. Requires admin permission.
// Deletes the old icon file from disk if present.
// POST /api/servers/{serverId}/icon (multipart/form-data)
func (h *AvatarHandler) UploadServerIcon(w http.ResponseWriter, r *http.Request) {
	serverID, ok := r.Context().Value(ctxkeys.ServerID).(string)
	if !ok || serverID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "server context required")
		return
	}

	fileURL, err := h.processUpload(w, r, files.KindServerIcon, serverID)
	if err != nil {
		pkg.Error(w, err)
		return
	}

	var server *models.Server
	err = h.replaceFile(r.Context(), fileURL, func(ctx context.Context) (*string, error) {
		current, err := h.serverService.GetServerRaw(ctx, serverID)
		if err != nil {
			return nil, err
		}
		old := current.IconURL
		server, err = h.serverService.UpdateIcon(ctx, serverID, fileURL)
		return old, err
	})
	if err != nil {
		pkg.Error(w, err)
		return
	}

	// IconURL already signed by serverService.UpdateIcon
	pkg.JSON(w, http.StatusOK, server)
}

// UploadServerBanner uploads the server banner (discovery card). Requires admin permission.
// Deletes the old banner file from disk if present.
// POST /api/servers/{serverId}/banner (multipart/form-data)
func (h *AvatarHandler) UploadServerBanner(w http.ResponseWriter, r *http.Request) {
	serverID, ok := r.Context().Value(ctxkeys.ServerID).(string)
	if !ok || serverID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "server context required")
		return
	}

	fileURL, err := h.processUpload(w, r, files.KindServerBanner, serverID)
	if err != nil {
		pkg.Error(w, err)
		return
	}

	var server *models.Server
	err = h.replaceFile(r.Context(), fileURL, func(ctx context.Context) (*string, error) {
		current, err := h.serverService.GetServerRaw(ctx, serverID)
		if err != nil {
			return nil, err
		}
		old := current.BannerURL
		server, err = h.serverService.UpdateBanner(ctx, serverID, fileURL)
		return old, err
	})
	if err != nil {
		pkg.Error(w, err)
		return
	}

	// BannerURL already signed by serverService.UpdateBanner
	pkg.JSON(w, http.StatusOK, server)
}

// replaceFile saves a new file URL ("" for none) and deletes the file no longer in use: the old one the save answers with,
// or the new one when it could not be saved. A client that hangs up cannot cut the save, which would leave that unknown.
func (h *AvatarHandler) replaceFile(ctx context.Context, uploaded string, save func(context.Context) (old *string, err error)) error {
	old, err := save(context.WithoutCancel(ctx))
	if err != nil {
		h.locator.DeleteFromURL(uploaded)
		return err
	}
	h.locator.DeleteFromURL(derefStr(old))
	return nil
}

// processUpload parses the multipart form, validates the file, saves it via the
// Locator, and returns the relative URL stored in DB.
func (h *AvatarHandler) processUpload(w http.ResponseWriter, r *http.Request, kind files.Kind, scopeID string) (string, error) {
	limitMultipartBody(w, r, avatarMaxSize, 1)
	if err := r.ParseMultipartForm(avatarMaxSize); err != nil {
		return "", fmt.Errorf("%w: failed to parse multipart form", pkg.ErrBadRequest)
	}

	file, header, err := r.FormFile("file")
	if err != nil {
		return "", fmt.Errorf("%w: file field is required", pkg.ErrBadRequest)
	}
	defer file.Close()

	if header.Size > avatarMaxSize {
		return "", fmt.Errorf("%w: file too large (max 8MB)", pkg.ErrBadRequest)
	}

	contentType := header.Header.Get("Content-Type")
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	mimeBase := strings.Split(contentType, ";")[0]
	mimeBase = strings.TrimSpace(mimeBase)

	if !allowedImageMimes[mimeBase] {
		return "", fmt.Errorf("%w: only image files are allowed (jpeg, png, gif, webp)", pkg.ErrBadRequest)
	}

	stored, err := h.pipeline.Store(r.Context(), kind, scopeID, file, header, avatarMaxSize)
	if err != nil {
		if errors.Is(err, files.ErrInvalidSegment) {
			return "", fmt.Errorf("%w: %v", pkg.ErrBadRequest, err)
		}
		return "", err
	}
	return stored.RelativeURL, nil
}

func derefStr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}
