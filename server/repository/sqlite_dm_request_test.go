package repository

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/akinalp/mqvi/models"
)

func channelState(t *testing.T, db *sql.DB) (string, sql.NullString) {
	t.Helper()
	var status string
	var initiator sql.NullString
	if err := db.QueryRow(`SELECT status, initiated_by FROM dm_channels WHERE id = 'c1'`).Scan(&status, &initiator); err != nil {
		t.Fatalf("read channel: %v", err)
	}
	return status, initiator
}

func messageCount(t *testing.T, db *sql.DB) int {
	t.Helper()
	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM dm_messages WHERE dm_channel_id = 'c1'`).Scan(&count); err != nil {
		t.Fatalf("count: %v", err)
	}
	return count
}

func TestCreateRequestMessage_StartsTheRequestWithItsMessageOnce(t *testing.T) {
	db, repo := newDMReadDB(t)
	ctx := context.Background()
	first, second := "hello", "again"

	err := repo.CreateRequestMessage(ctx, &models.DMMessage{DMChannelID: "c1", UserID: "me", Content: &first})
	raced := repo.CreateRequestMessage(ctx, &models.DMMessage{DMChannelID: "c1", UserID: "friend", Content: &second})

	if err != nil {
		t.Fatalf("CreateRequestMessage: %v", err)
	}
	if status, initiator := channelState(t, db); status != models.DMStatusPending || initiator.String != "me" {
		t.Errorf("channel = %s by %v, want pending by me", status, initiator)
	}
	if !errors.Is(raced, ErrRequestStarted) || messageCount(t, db) != 1 {
		t.Errorf("second request: err = %v, messages %d; want ErrRequestStarted and only the first message", raced, messageCount(t, db))
	}
}

// The message cannot be stored (its nonce is taken): the conversation stays as it was. A request without its message
// would refuse its own initiator's every retry as "already sent" (#61).
func TestCreateRequestMessage_LeavesTheConversationAsItWasWhenTheMessageFails(t *testing.T) {
	db, repo := newDMReadDB(t)
	ctx := context.Background()
	nonce, text := "n1", "hi"
	for _, seed := range []string{
		`INSERT INTO users (id, username, password_hash) VALUES ('third', 'third', 'x')`,
		`INSERT INTO dm_channels (id, user1_id, user2_id) VALUES ('c2', 'me', 'third')`,
	} {
		if _, err := db.Exec(seed); err != nil {
			t.Fatalf("seed: %v", err)
		}
	}
	if err := repo.CreateMessage(ctx, &models.DMMessage{DMChannelID: "c2", UserID: "me", Content: &text, ClientNonce: &nonce}); err != nil {
		t.Fatalf("seed message: %v", err)
	}

	err := repo.CreateRequestMessage(ctx, &models.DMMessage{DMChannelID: "c1", UserID: "me", Content: &text, ClientNonce: &nonce})

	if !errors.Is(err, ErrDuplicateClientNonce) {
		t.Fatalf("err = %v, want ErrDuplicateClientNonce", err)
	}
	if status, initiator := channelState(t, db); status != models.DMStatusAccepted || initiator.Valid {
		t.Errorf("channel = %s by %v, want accepted and never requested", status, initiator)
	}
}
