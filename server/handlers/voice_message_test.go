package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

type activeVoiceRoom struct{}

func (activeVoiceRoom) VoiceChatSession(string) (int64, []string) { return 1, []string{"author"} }

type voiceUploads struct{}

func (voiceUploads) DeleteFromURL(string) {}
func (voiceUploads) Store(_ context.Context, kind files.Kind, id string, _ multipart.File, header *multipart.FileHeader, _ int64) (*services.StoredUpload, error) {
	if kind != files.KindVoiceMsg || id != "room" {
		return nil, fmt.Errorf("wrong file scope")
	}
	return &services.StoredUpload{RelativeURL: "/uploads/" + header.Filename}, nil
}

func TestVoiceChatHTTP(t *testing.T) {
	f := dbtest.New(t)
	f.User("author")
	signer := &testutil.MockFileURLSigner{}
	chat := services.NewVoiceMessageService(repository.NewSQLiteVoiceMessageRepo(f.DB), activeVoiceRoom{}, &testutil.MockBroadcaster{}, signer, &testutil.MockFileDeleter{}, &testutil.MockChannelPermResolver{})
	h := NewVoiceMessageHandler(chat, voiceUploads{}, nil, 1024)
	request := func(method, path, contentType string, body io.Reader, handler http.HandlerFunc, want int) json.RawMessage {
		t.Helper()
		req := httptest.NewRequest(method, path, body)
		req.SetPathValue("channelId", "room")
		req.Header.Set("Content-Type", contentType)
		req = req.WithContext(context.WithValue(req.Context(), ctxkeys.User, &models.User{ID: "author"}))
		w := httptest.NewRecorder()
		handler(w, req)
		if w.Code != want {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body)
		}
		var resp struct {
			Data json.RawMessage `json:"data"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		return resp.Data
	}
	request("POST", "/messages?session_id=2", "application/json", strings.NewReader(`{"content":"old"}`), h.Create, http.StatusConflict)
	data := request("POST", "/messages", "application/json", strings.NewReader(`{"content":"original"}`), h.Create, http.StatusCreated)
	var original models.VoiceMessage
	if err := json.Unmarshal(data, &original); err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	if err := form.WriteField("reply_to_id", original.ID); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 10; i++ {
		part, err := form.CreateFormFile("files", fmt.Sprintf("%d.txt", i))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(part, "attachment"); err != nil {
			t.Fatal(err)
		}
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	data = request("POST", "/messages", form.FormDataContentType(), &buf, h.Create, http.StatusCreated)
	var reply models.VoiceMessage
	if err := json.Unmarshal(data, &reply); err != nil || reply.ReferencedMessage == nil || reply.ReferencedMessage.ID != original.ID || len(reply.Attachments) != 10 {
		t.Fatalf("file reply: %s %v", data, err)
	}
	add := func(w http.ResponseWriter, r *http.Request) {
		r.SetPathValue("messageId", reply.ID)
		h.SetReaction(w, r)
	}
	request("PUT", "/reactions", "application/json", strings.NewReader(`{"emoji":"🙂","active":true}`), add, http.StatusOK)
	request("PUT", "/reactions", "application/json", strings.NewReader(`{"emoji":"🙂"}`), add, http.StatusBadRequest)
	legacy := request("GET", "/messages", "", nil, h.List, http.StatusOK)
	if len(legacy) == 0 || legacy[0] != '[' {
		t.Fatal("legacy list must remain an array")
	}
	data = request("GET", "/messages?view=session", "", nil, h.List, http.StatusOK)
	var page struct {
		Session  string                `json:"session_id"`
		Messages []models.VoiceMessage `json:"messages"`
	}
	if err := json.Unmarshal(data, &page); err != nil || page.Session != "1" || len(page.Messages) != 2 || len(page.Messages[1].Reactions) != 1 {
		t.Fatalf("session: %s %v", data, err)
	}
}
