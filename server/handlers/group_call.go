package handlers

import (
	"net/http"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/services"
)

type GroupCallHandler struct {
	groups *GroupDMHandler
	calls  *services.GroupCalls
}

func NewGroupCallHandler(groups *GroupDMHandler, calls *services.GroupCalls) *GroupCallHandler {
	return &GroupCallHandler{groups, calls}
}

func (h *GroupCallHandler) State(w http.ResponseWriter, r *http.Request) {
	user := h.groups.actor(w, r, nil)
	if user == "" {
		return
	}
	state, err := h.calls.State(r.Context(), user, r.PathValue("groupId"))
	groupResult(w, state, err)
}

func (h *GroupCallHandler) Command(w http.ResponseWriter, r *http.Request) {
	var cmd models.GroupCallCommand
	user := h.groups.actor(w, r, &cmd)
	if user == "" {
		return
	}
	sid, _ := r.Context().Value(ctxkeys.AuthSessionID).(string)
	state, err := h.calls.Command(r.Context(), user, sid, r.PathValue("groupId"), cmd)
	groupResult(w, state, err)
}

func (h *GroupCallHandler) Rejoin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	key, ok := decodeCallKey(w, r)
	if !ok {
		return
	}
	if name := r.Header.Get("X-Mqvi-Room"); name != "" {
		current, authorized := h.calls.CheckRoom(r.PathValue("id"), key, name)
		switch {
		case !authorized:
			w.WriteHeader(http.StatusForbidden)
		case !current:
			w.WriteHeader(http.StatusConflict)
		default:
			w.WriteHeader(http.StatusNoContent)
		}
		return
	}
	grant, err := h.calls.Rejoin(r.Context(), r.PathValue("id"), key)
	groupResult(w, grant, err)
}
