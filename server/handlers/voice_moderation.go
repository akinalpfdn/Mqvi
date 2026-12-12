package handlers

import (
	"encoding/json"
	"net/http"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/services"
)

const maxVoiceModerationBody = 1 << 10

// VoiceModerationHandler serves members' server mute and server deafen.
type VoiceModerationHandler struct {
	moderation services.VoiceModerationService
}

func NewVoiceModerationHandler(moderation services.VoiceModerationService) *VoiceModerationHandler {
	return &VoiceModerationHandler{moderation: moderation}
}

// Set applies or lifts a member's server mute / deafen; omitted fields stay as they are.
// PUT /api/servers/{serverId}/members/{id}/voice-moderation
// Body: {"server_muted"?: bool, "server_deafened"?: bool}
func (h *VoiceModerationHandler) Set(w http.ResponseWriter, r *http.Request) {
	actor, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}
	serverID, ok := r.Context().Value(ctxkeys.ServerID).(string)
	if !ok || serverID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "server context required")
		return
	}

	var change models.VoiceModerationChange
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxVoiceModerationBody)).Decode(&change); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}

	stored, err := h.moderation.Set(r.Context(), serverID, actor.ID, r.PathValue("id"), change)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, stored)
}

// List returns the server's members with a server mute or deafen, by user id.
// GET /api/servers/{serverId}/voice-moderation
func (h *VoiceModerationHandler) List(w http.ResponseWriter, r *http.Request) {
	serverID, ok := r.Context().Value(ctxkeys.ServerID).(string)
	if !ok || serverID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "server context required")
		return
	}

	flags, err := h.moderation.List(r.Context(), serverID)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, flags)
}
