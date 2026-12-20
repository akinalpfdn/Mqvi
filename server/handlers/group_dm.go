package handlers

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
)

type GroupDMHandler struct {
	service   *services.GroupDMMembership
	writes    *ratelimit.MessageRateLimiter
	urlSigner services.FileURLSigner
}

func NewGroupDMHandler(service *services.GroupDMMembership, writes *ratelimit.MessageRateLimiter, urlSigner services.FileURLSigner) *GroupDMHandler {
	return &GroupDMHandler{service: service, writes: writes, urlSigner: urlSigner}
}

func (h *GroupDMHandler) signRoster(group *models.GroupDM) {
	group.AvatarURL = services.SignedGroupPhoto(h.urlSigner, group.ID, group.AvatarURL)
	for i := range group.Members {
		member := &group.Members[i]
		services.SignGroupAvatar(h.urlSigner, member.UserID, &member.GroupProfile)
	}
}

func (h *GroupDMHandler) actor(w http.ResponseWriter, r *http.Request, body any) string {
	u, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok || u == nil || u.ID == "" {
		pkg.Error(w, pkg.ErrUnauthorized)
		return ""
	}
	w.Header().Set("Cache-Control", "no-store")
	if body != nil {
		if rateLimited(w, h.writes, u.ID) {
			return ""
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
		dec.DisallowUnknownFields()
		if dec.Decode(body) != nil || dec.Decode(new(any)) != io.EOF {
			pkg.Error(w, pkg.ErrBadRequest)
			return ""
		}
	}
	return u.ID
}

func groupResult(w http.ResponseWriter, data any, err error) {
	if err != nil {
		pkg.Error(w, err)
		return
	}
	pkg.JSON(w, http.StatusOK, data)
}

func (h *GroupDMHandler) List(w http.ResponseWriter, r *http.Request) {
	actor := h.actor(w, r, nil)
	if actor == "" {
		return
	}
	page, err := h.service.List(r.Context(), actor, r.URL.Query().Get("after"))
	if err == nil {
		for i := range page.Items {
			item := &page.Items[i]
			item.AvatarURL = services.SignedGroupPhoto(h.urlSigner, item.ID, item.AvatarURL)
		}
	}
	groupResult(w, page, err)
}

func (h *GroupDMHandler) Get(w http.ResponseWriter, r *http.Request) {
	actor := h.actor(w, r, nil)
	if actor == "" {
		return
	}
	group, err := h.service.Get(r.Context(), actor, r.PathValue("groupId"))
	if err == nil {
		h.signRoster(group)
	}
	groupResult(w, group, err)
}

func (h *GroupDMHandler) Create(w http.ResponseWriter, r *http.Request) {
	var req models.CreateGroupDMRequest
	actor := h.actor(w, r, &req)
	if actor == "" {
		return
	}
	group, created, err := h.service.Create(r.Context(), actor, req)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	h.signRoster(group)
	if created {
		pkg.JSON(w, http.StatusCreated, group)
		return
	}
	pkg.JSON(w, http.StatusOK, group)
}

func (h *GroupDMHandler) UpdateInfo(w http.ResponseWriter, r *http.Request) {
	var req struct {
		models.GroupDMVersion
		Name        string  `json:"name"`
		Description *string `json:"description"`
		Remove      bool    `json:"remove_avatar"`
	}
	var actor string
	var edit services.GroupInfoUpdate
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
		actor = h.actor(w, r, nil)
		if actor == "" || rateLimited(w, h.writes, actor) {
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, avatarMaxSize+multipartOverheadBytes)
		if r.ParseMultipartForm(avatarMaxSize) != nil || len(r.MultipartForm.File) != 1 || len(r.MultipartForm.File["avatar"]) != 1 ||
			!r.PostForm.Has("description") || r.PostForm.Has("remove_avatar") {
			pkg.Error(w, pkg.ErrBadRequest)
			return
		}
		req.MembershipID = r.PostForm.Get("membership_id")
		revision, err := strconv.ParseInt(r.PostForm.Get("revision"), 10, 64)
		if err != nil || revision < 1 || req.MembershipID == "" {
			pkg.Error(w, pkg.ErrBadRequest)
			return
		}
		req.Revision = revision
		req.Name = r.PostForm.Get("name")
		description := r.PostForm.Get("description")
		req.Description = &description
		edit.Avatar = r.MultipartForm.File["avatar"][0]
	} else {
		actor = h.actor(w, r, &req)
		if actor == "" {
			return
		}
	}
	if req.Description == nil {
		pkg.Error(w, pkg.ErrBadRequest)
		return
	}
	req.GroupID = r.PathValue("groupId")
	edit.Name, edit.Description, edit.RemoveAvatar = req.Name, *req.Description, req.Remove
	groupResult(w, nil, h.service.UpdateInfo(r.Context(), actor, req.GroupDMVersion, edit))
}

func (h *GroupDMHandler) Add(w http.ResponseWriter, r *http.Request) {
	var req struct {
		models.GroupDMVersion
		Friends []string `json:"friend_ids"`
	}
	actor := h.actor(w, r, &req)
	if actor == "" {
		return
	}
	req.GroupID = r.PathValue("groupId")
	invited, err := h.service.Add(r.Context(), actor, req.GroupDMVersion, req.Friends)
	groupResult(w, map[string][]string{"invited_ids": invited}, err)
}

func (h *GroupDMHandler) SetAdmin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		models.GroupDMVersion
		Admin *bool `json:"is_admin"`
	}
	actor := h.actor(w, r, &req)
	if actor == "" {
		return
	}
	if req.Admin == nil {
		pkg.Error(w, pkg.ErrBadRequest)
		return
	}
	req.GroupID = r.PathValue("groupId")
	groupResult(w, nil, h.service.SetAdmin(r.Context(), actor, req.GroupDMVersion, r.PathValue("userId"), *req.Admin))
}

func (h *GroupDMHandler) Transfer(w http.ResponseWriter, r *http.Request) {
	var version models.GroupDMVersion
	actor := h.actor(w, r, &version)
	if actor == "" {
		return
	}
	version.GroupID = r.PathValue("groupId")
	groupResult(w, nil, h.service.Transfer(r.Context(), actor, version, r.PathValue("userId")))
}

func (h *GroupDMHandler) Remove(w http.ResponseWriter, r *http.Request) {
	var version models.GroupDMVersion
	actor := h.actor(w, r, &version)
	if actor == "" {
		return
	}
	version.GroupID = r.PathValue("groupId")
	groupResult(w, nil, h.service.Remove(r.Context(), actor, version, r.PathValue("userId")))
}

func (h *GroupDMHandler) Leave(w http.ResponseWriter, r *http.Request) {
	var version models.GroupDMVersion
	actor := h.actor(w, r, &version)
	if actor == "" {
		return
	}
	version.GroupID = r.PathValue("groupId")
	groupResult(w, nil, h.service.Leave(r.Context(), actor, version))
}

func (h *GroupDMHandler) Respond(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Accept *bool `json:"accept"`
	}
	actor := h.actor(w, r, &req)
	if actor == "" {
		return
	}
	if req.Accept == nil {
		pkg.Error(w, pkg.ErrBadRequest)
		return
	}
	groupResult(w, nil, h.service.Respond(r.Context(), actor, r.PathValue("inviteId"), *req.Accept))
}
