package handlers

import (
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
	"github.com/google/uuid"
)

type SoundboardHandler struct {
	service        services.SoundboardService
	storageService services.StorageService
	maxUpload      int64
	urlSigner      services.FileURLSigner
	callLimiter    *ratelimit.MessageRateLimiter
}

func NewSoundboardHandler(service services.SoundboardService, storageService services.StorageService, maxUpload int64, urlSigner services.FileURLSigner, callLimiter *ratelimit.MessageRateLimiter) *SoundboardHandler {
	return &SoundboardHandler{service: service, storageService: storageService, maxUpload: maxUpload, urlSigner: urlSigner, callLimiter: callLimiter}
}

// List returns all sounds for a server.
func (h *SoundboardHandler) List(w http.ResponseWriter, r *http.Request) {
	serverID, ok := r.Context().Value(ctxkeys.ServerID).(string)
	if !ok || serverID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "server context required")
		return
	}

	sounds, err := h.service.List(r.Context(), serverID)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	for i := range sounds {
		sounds[i].FileURL = h.urlSigner.SignURL(sounds[i].FileURL)
	}
	pkg.JSON(w, http.StatusOK, sounds)
}

// ListAll returns the sounds of every server the user is in.
// GET /api/soundboard/sounds
func (h *SoundboardHandler) ListAll(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}

	sounds, err := h.service.ListForUser(r.Context(), user.ID)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	for i := range sounds {
		sounds[i].FileURL = h.urlSigner.SignURL(sounds[i].FileURL)
	}
	pkg.JSON(w, http.StatusOK, sounds)
}

// Create uploads a new sound.
func (h *SoundboardHandler) Create(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	serverID, ok := r.Context().Value(ctxkeys.ServerID).(string)
	if !ok || serverID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "server context required")
		return
	}

	limitMultipartBody(w, r, h.maxUpload, 1)
	if err := r.ParseMultipartForm(h.maxUpload); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid multipart form")
		return
	}

	name := r.FormValue("name")
	emoji := r.FormValue("emoji")
	durationStr := r.FormValue("duration_ms")

	durationMs, err := strconv.Atoi(durationStr)
	if err != nil || durationMs <= 0 {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "duration_ms is required and must be a positive integer")
		return
	}

	file, header, err := r.FormFile("file")
	if err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "file is required")
		return
	}
	defer file.Close()

	if err := h.storageService.Reserve(r.Context(), user.ID, header.Size); err != nil {
		pkg.Error(w, err)
		return
	}

	req := &models.CreateSoundboardSoundRequest{
		Name: name,
	}
	if emoji != "" {
		req.Emoji = &emoji
	}

	sound, err := h.service.Create(r.Context(), serverID, user.ID, req, file, header, durationMs)
	if err != nil {
		releaseQuota(r.Context(), h.storageService, "soundboard", user.ID, header.Size)
		pkg.Error(w, err)
		return
	}
	sound.FileURL = h.urlSigner.SignURL(sound.FileURL)
	pkg.JSON(w, http.StatusCreated, sound)
}

// Update modifies a sound's name or emoji.
func (h *SoundboardHandler) Update(w http.ResponseWriter, r *http.Request) {
	serverID := r.PathValue("serverId")
	id := r.PathValue("soundId")
	if id == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "sound id required")
		return
	}

	var req models.UpdateSoundboardSoundRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}

	sound, err := h.service.Update(r.Context(), serverID, id, &req)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	sound.FileURL = h.urlSigner.SignURL(sound.FileURL)
	pkg.JSON(w, http.StatusOK, sound)
}

// Delete removes a sound.
func (h *SoundboardHandler) Delete(w http.ResponseWriter, r *http.Request) {
	serverID := r.PathValue("serverId")
	id := r.PathValue("soundId")
	if id == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "sound id required")
		return
	}

	if err := h.service.Delete(r.Context(), serverID, id); err != nil {
		pkg.Error(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// Play broadcasts a sound to the voice channel.
func (h *SoundboardHandler) Play(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	serverID, ok := r.Context().Value(ctxkeys.ServerID).(string)
	if !ok || serverID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "server context required")
		return
	}

	soundID := r.PathValue("soundId")
	if soundID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "sound id required")
		return
	}

	if err := h.service.Play(r.Context(), serverID, soundID, user.ID, user.Username); err != nil {
		pkg.Error(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *SoundboardHandler) PlayInCall(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, _ := ctx.Value(ctxkeys.User).(*models.User)
	sid, _ := ctx.Value(ctxkeys.AuthSessionID).(string)
	if user == nil || sid == "" {
		pkg.Error(w, pkg.ErrUnauthorized)
		return
	}
	serverID, _ := ctx.Value(ctxkeys.ServerID).(string)
	perms, _ := ctx.Value(ctxkeys.Permissions).(models.Permission)
	callID, soundID := r.PathValue("callId"), r.PathValue("soundId")
	app := r.URL.Query().Get("instance_id")
	parsed, err := uuid.Parse(callID)
	if err != nil || parsed.String() != callID || app == "" || len(app) > models.MaxInstanceIDLength || serverID == "" || soundID == "" {
		pkg.Error(w, pkg.ErrBadRequest)
		return
	}
	if !h.callLimiter.Allow(user.ID) {
		w.Header().Set("Retry-After", strconv.Itoa(h.callLimiter.CooldownSeconds(user.ID)))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many soundboard requests")
		return
	}
	err = h.service.PlayInCall(ctx, services.CallSoundRequest{
		ServerID: serverID, SoundID: soundID, Permissions: perms, UserID: user.ID, Username: user.Username,
		CallID: callID, InstanceID: app, AuthSessionID: sid,
	})
	if err != nil {
		pkg.Error(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
