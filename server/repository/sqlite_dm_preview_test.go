package repository

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/akinalp/mqvi/models"
)

func TestDMInboxPreview(t *testing.T) {
	db, repo := newDMReadDB(t)
	ctx := context.Background()
	list := func() models.DMChannelWithUser {
		t.Helper()
		channels, err := repo.ListChannels(ctx, "me")
		if err != nil || len(channels) != 1 {
			t.Fatalf("channels: %v %v", channels, err)
		}
		return channels[0]
	}
	if list().LastMessage != nil {
		t.Fatal("preview in empty conversation")
	}
	first := send(t, repo, "friend", "first")
	last := send(t, repo, "me", strings.Repeat("ğ", 160))
	if _, err := db.Exec("UPDATE dm_messages SET created_at=(SELECT created_at FROM dm_messages WHERE id=?) WHERE id=?", last, first); err != nil {
		t.Fatal(err)
	}
	ch := list()
	if p := ch.LastMessage; p == nil || p.ID != last || p.UserID != "me" || p.Content != strings.Repeat("ğ", 140) || p.Kind != "text" || ch.UnreadCount != 1 {
		t.Fatalf("tie: %+v unread=%d", p, ch.UnreadCount)
	}
	if _, err := repo.UpdateMessage(ctx, last, &models.UpdateDMMessageRequest{Content: "edited"}); err != nil {
		t.Fatal(err)
	}
	if p := list().LastMessage; p == nil || p.EditedAt == nil || p.Content != "edited" {
		t.Fatalf("edit: %+v", p)
	}
	if _, err := repo.DeleteMessage(ctx, last); err != nil {
		t.Fatal(err)
	}
	if p := list().LastMessage; p == nil || p.ID != first || p.Content != "first" {
		t.Fatalf("delete: %+v", p)
	}
	if _, err := db.Exec("INSERT INTO friendships(id,user_id,friend_id,status) VALUES('b','me','friend','blocked')"); err != nil {
		t.Fatal(err)
	}
	if list().LastMessage != nil {
		t.Fatal("blocked user preview")
	}
	if other, err := repo.ListChannels(ctx, "outsider"); err != nil || len(other) != 0 {
		t.Fatalf("outsider: %v %v", other, err)
	}
}

func TestDMInboxPreviewKindsAndPrivacy(t *testing.T) {
	db, repo := newDMReadDB(t)
	ctx := context.Background()
	preview := func(kind string) *models.DMPreview {
		t.Helper()
		rows, err := repo.ListChannels(ctx, "me")
		if err != nil || len(rows) != 1 || rows[0].LastMessage == nil || rows[0].LastMessage.Kind != kind {
			t.Fatalf("expected %s: %+v %v", kind, rows, err)
		}
		return rows[0].LastMessage
	}
	mime := "audio/webm"
	if err := repo.CreateMessage(ctx, &models.DMMessage{DMChannelID: "c1", UserID: "friend",
		Attachments: []models.DMAttachment{{Filename: "private.webm", FileURL: "/private", MimeType: &mime}}}); err != nil {
		t.Fatal(err)
	}
	preview("audio")
	call := &models.DMMessage{DMChannelID: "c1", UserID: "friend", MessageType: "call", CallMeta: &models.CallMeta{CallType: "video", Outcome: "missed"}}
	if err := repo.CreateMessage(ctx, call); err != nil {
		t.Fatal(err)
	}
	if p := preview("call"); p.CallMeta == nil || p.CallMeta.Outcome != "missed" {
		t.Fatalf("call: %+v", p)
	}
	secret := "secret"
	encrypted := &models.DMMessage{DMChannelID: "c1", UserID: "friend", Content: &secret, EncryptionVersion: 1, Ciphertext: &secret}
	if err := repo.CreateMessage(ctx, encrypted); err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(preview("encrypted"))
	if err != nil || strings.Contains(string(data), "secret") || strings.Contains(string(data), "content") || strings.Contains(string(data), "ciphertext") {
		t.Fatalf("unexpected encrypted fields: %s %v", data, err)
	}
	if _, err := db.Exec("UPDATE dm_channels SET status='pending'"); err != nil {
		t.Fatal(err)
	}
	rows, err := repo.ListChannels(ctx, "me")
	if err != nil || len(rows) != 1 || rows[0].LastMessage != nil {
		t.Fatalf("pending: %+v %v", rows, err)
	}
}
