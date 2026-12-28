package handlers

import (
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"strconv"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
)

type GroupChatHandler struct {
	chat           *services.GroupChat
	sends, actions *ratelimit.MessageRateLimiter
	maxFile        int64
	urlSigner      services.FileURLSigner
}

func NewGroupChatHandler(chat *services.GroupChat, sends, actions *ratelimit.MessageRateLimiter, maxFile int64, urlSigner services.FileURLSigner) *GroupChatHandler {
	return &GroupChatHandler{chat: chat, sends: sends, actions: actions, maxFile: maxFile, urlSigner: urlSigner}
}

func (h *GroupChatHandler) signMessage(msg *models.GroupMessage) {
	services.SignMessageSticker(h.urlSigner, msg.Sticker)
	services.SignGroupAvatar(h.urlSigner, msg.UserID, &msg.Author)
	if reply := msg.Reply; reply != nil && !reply.Deleted {
		services.SignGroupAvatar(h.urlSigner, reply.UserID, &reply.Author)
	}
}

func groupUser(w http.ResponseWriter, r *http.Request) string {
	w.Header().Set("Cache-Control", "no-store")
	u, _ := r.Context().Value(ctxkeys.User).(*models.User)
	if u == nil || u.ID == "" {
		pkg.Error(w, pkg.ErrUnauthorized)
		return ""
	}
	return u.ID
}

func groupCursor(s string) (int64, error) {
	if s == "" {
		return 0, nil
	}
	return strconv.ParseInt(s, 10, 64)
}

func (h *GroupChatHandler) History(w http.ResponseWriter, r *http.Request) {
	user := groupUser(w, r)
	if user == "" {
		return
	}
	q := r.URL.Query()
	before, e1 := groupCursor(q.Get("before"))
	after, e2 := groupCursor(q.Get("after"))
	if e1 != nil || e2 != nil {
		pkg.Error(w, pkg.ErrBadRequest)
		return
	}
	out, err := h.chat.History(r.Context(), user, r.PathValue("groupId"), models.GroupPageQuery{Before: before, After: after, Search: q.Get("q"), Pinned: q.Get("pinned") == "1"})
	if err == nil {
		for i := range out.Messages {
			h.signMessage(&out.Messages[i])
		}
	}
	groupResult(w, out, err)
}

func groupBody(w http.ResponseWriter, r *http.Request, out any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(out) != nil || dec.Decode(new(any)) != io.EOF {
		pkg.Error(w, pkg.ErrBadRequest)
		return false
	}
	return true
}

func (h *GroupChatHandler) Send(w http.ResponseWriter, r *http.Request) {
	user := groupUser(w, r)
	if user == "" || rateLimited(w, h.sends, user) {
		return
	}
	var req models.SendGroupMessage
	var headers []*multipart.FileHeader
	if isMultipart(r.Header.Get("Content-Type")) {
		limitMultipartBody(w, r, h.maxFile, maxDMUploadFiles)
		if err := r.ParseMultipartForm(8 << 20); err != nil {
			pkg.Error(w, pkg.ErrBadRequest)
			return
		}
		defer r.MultipartForm.RemoveAll()
		headers = r.MultipartForm.File["files"]
		if len(headers) == 0 || len(headers) > maxDMUploadFiles || len(r.MultipartForm.File) != 1 {
			pkg.Error(w, pkg.ErrBadRequest)
			return
		}
		for k, v := range r.MultipartForm.Value {
			if len(v) != 1 || (k != "content" && k != "membership_id" && k != "client_nonce" && k != "reply_to") {
				pkg.Error(w, pkg.ErrBadRequest)
				return
			}
		}
		req = models.SendGroupMessage{MembershipID: r.PostForm.Get("membership_id"), Content: r.PostForm.Get("content"), ClientNonce: r.PostForm.Get("client_nonce"), ReplyTo: r.PostForm.Get("reply_to")}
	} else if !groupBody(w, r, &req) {
		return
	}
	msg, created, err := h.chat.Send(r.Context(), user, r.PathValue("groupId"), req, headers)
	if err != nil {
		pkg.Error(w, err)
		return
	}
	h.signMessage(msg)
	if created {
		pkg.JSON(w, http.StatusCreated, msg)
		return
	}
	pkg.JSON(w, http.StatusOK, msg)
}

func (h *GroupChatHandler) Modify(w http.ResponseWriter, r *http.Request) {
	user := groupUser(w, r)
	if user == "" || rateLimited(w, h.actions, user) {
		return
	}
	var req struct {
		Membership string `json:"membership_id"`
		Content    string `json:"content"`
		Emoji      string `json:"emoji"`
		Enabled    *bool  `json:"enabled"`
	}
	if !groupBody(w, r, &req) {
		return
	}
	a := services.GroupActor{Group: r.PathValue("groupId"), User: user, Membership: req.Membership}
	id := r.PathValue("messageId")
	ctx := r.Context()
	var err error
	switch r.Method {
	case http.MethodPatch:
		err = h.chat.Edit(ctx, a, id, req.Content)
	case http.MethodDelete:
		err = h.chat.Delete(ctx, a, id)
	case http.MethodPut:
		if req.Enabled == nil {
			pkg.Error(w, pkg.ErrBadRequest)
			return
		}
		switch r.PathValue("action") {
		case "pin":
			err = h.chat.Pin(ctx, a, id, *req.Enabled)
		case "reaction":
			err = h.chat.React(ctx, a, id, req.Emoji, *req.Enabled)
		case "receipt":
			err = h.chat.Acknowledge(ctx, a, id, *req.Enabled)
		case "":
			err = h.chat.Mute(ctx, a, *req.Enabled)
		default:
			err = pkg.ErrNotFound
		}
	}
	groupResult(w, nil, err)
}
