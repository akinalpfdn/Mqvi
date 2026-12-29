package services

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

// StoreFiles stores a message's files under the id the message will get, before the message exists. It returns what it
// stored even when it fails; whoever called it deletes those files when the message is not stored.
type StoreFiles[A any] func(ctx context.Context, messageID string) ([]A, error)

// newMessageID makes an id in the format the database gives messages. A message with files needs its id first: the files
// are stored under it.
func newMessageID() (string, error) {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("make a message id: %w", err)
	}
	return hex.EncodeToString(b), nil
}

// errStickerEdit refuses to give a sticker message a text.
func errStickerEdit() error {
	return fmt.Errorf("%w: a sticker cannot be edited", pkg.ErrBadRequest)
}

// withPosition adds the change's place in its conversation to an event payload.
func withPosition(data map[string]any, position models.ChangePosition) map[string]any {
	data["change_seq"] = position.ChangeSeq
	data["prev_seq"] = position.PrevSeq
	return data
}

// deleteStoredFile removes a message file and its preview from disk.
func deleteStoredFile(files FileDeleter, fileURL string, thumbURL *string) {
	files.DeleteFromURL(fileURL)
	if thumbURL != nil {
		files.DeleteFromURL(*thumbURL)
	}
}
