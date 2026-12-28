package models

import (
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

// MaxMessageLength applies to both channel and DM messages.
// Must match the frontend constant in client/src/utils/constants.ts.
const MaxMessageLength = 999

// MessageReference holds a preview of the replied-to message.
// If the original message was deleted, Author and Content will be nil.
type MessageReference struct {
	ID      string  `json:"id"`
	Author  *User   `json:"author,omitempty"`
	Content *string `json:"content"`
	// Sticker: the message is a sticker, and Content only its stand-in text.
	Sticker bool `json:"sticker,omitempty"`
}

type Message struct {
	ID          string       `json:"id"`
	ChannelID   string       `json:"channel_id"`
	UserID      string       `json:"user_id"`
	// ServerID is a transient field (not stored in DB) populated before WS broadcast
	// so clients know which server a message belongs to without a channel lookup.
	ServerID    string       `json:"server_id,omitempty"`
	Content     *string      `json:"content"`
	EditedAt    *time.Time   `json:"edited_at"`
	CreatedAt   time.Time    `json:"created_at"`
	ReplyToID   *string      `json:"reply_to_id"`
	Author      *User        `json:"author,omitempty"`       // populated via JOIN
	Attachments []Attachment    `json:"attachments,omitempty"`
	Mentions     []string        `json:"mentions"`
	RoleMentions []string        `json:"role_mentions"`
	Reactions   []ReactionGroup `json:"reactions"`
	ReferencedMessage *MessageReference `json:"referenced_message,omitempty"`
	// Sticker: the message is this sticker, and Content only its stand-in text.
	Sticker *MessageSticker `json:"sticker,omitempty"`

	// E2EE fields — when encryption_version > 0, Content is nil
	// and the payload is in Ciphertext (opaque base64 blob).
	EncryptionVersion int     `json:"encryption_version"`         // 0=plaintext, 1=E2EE
	Ciphertext        *string `json:"ciphertext,omitempty"`
	SenderDeviceID    *string `json:"sender_device_id,omitempty"`
	E2EEMetadata      *string `json:"e2ee_metadata,omitempty"`

	// ClientNonce is the sender's idempotency key, echoed so the sender can match the message to its
	// pending copy, whichever way the message reaches it.
	ClientNonce *string `json:"client_nonce,omitempty"`

	// ChangePosition is set by the write that made the change; pages do not carry it.
	ChangePosition
}

type Attachment struct {
	ID        string    `json:"id"`
	MessageID string    `json:"message_id"`
	Filename  string    `json:"filename"`
	FileURL   string    `json:"file_url"`
	FileSize  *int64    `json:"file_size"`
	MimeType  *string   `json:"mime_type"`
	CreatedAt time.Time `json:"created_at"`
	// Companion preview. Nil for attachments uploaded before thumbnails existed, and for types
	// that have no preview — every consumer must treat its absence as normal.
	ThumbURL    *string `json:"thumb_url,omitempty"`
	ThumbWidth  *int    `json:"thumb_width,omitempty"`
	ThumbHeight *int    `json:"thumb_height,omitempty"`
	// Charged to the uploader's quota like the original, so the delete path knows what to release.
	ThumbSize *int64 `json:"thumb_size,omitempty"`
}

// MessagePage is the cursor-based pagination response.
type MessagePage struct {
	Messages []Message `json:"messages"`
	HasMore  bool      `json:"has_more"`
	// CursorMissing: the cursor's message is not in this conversation; the page is empty and says nothing about what
	// lies before it.
	CursorMissing bool `json:"cursor_missing"`
	// ChangesSeq: the change log's head when the page was read; the feed goes on from it (design 009).
	ChangesSeq int64 `json:"changes_seq"`
}

// CreateMessageRequest — E2EE: when encryption_version=1, ciphertext is
// required and content may be empty. HasFiles is set by the service layer.
type CreateMessageRequest struct {
	Content   string  `json:"content"`
	ReplyToID *string `json:"reply_to_id,omitempty"`
	HasFiles  bool    `json:"-"`
	// ClientNonce makes the send idempotent: a repeat with the same nonce returns the stored
	// message instead of creating a second one.
	ClientNonce string `json:"client_nonce,omitempty"`
	// StickerID sends a sticker the sender keeps, as the whole message.
	StickerID string `json:"sticker_id,omitempty"`

	EncryptionVersion int     `json:"encryption_version"`
	Ciphertext        *string `json:"ciphertext,omitempty"`
	SenderDeviceID    *string `json:"sender_device_id,omitempty"`
	E2EEMetadata      *string `json:"e2ee_metadata,omitempty"`
}

func (r *CreateMessageRequest) Validate() error {
	if err := validateClientNonce(r.ClientNonce); err != nil {
		return err
	}
	if r.StickerID != "" {
		text, err := stickerMessageText(r.StickerID, r.Content, r.HasFiles, r.EncryptionVersion)
		r.Content = text
		return err
	}
	r.Content = strings.TrimSpace(r.Content)
	contentLen := utf8.RuneCountInString(r.Content)

	if r.EncryptionVersion == 1 {
		if r.Ciphertext == nil || *r.Ciphertext == "" {
			return fmt.Errorf("ciphertext is required for encrypted messages")
		}
		if r.SenderDeviceID == nil || *r.SenderDeviceID == "" {
			return fmt.Errorf("sender_device_id is required for encrypted messages")
		}
		return nil
	}

	// Plaintext — file-only messages may have empty content
	if r.HasFiles && contentLen == 0 {
		return nil
	}

	if contentLen < 1 {
		return fmt.Errorf("message content is required")
	}
	if contentLen > MaxMessageLength {
		return fmt.Errorf("message content must be at most %d characters", MaxMessageLength)
	}
	return nil
}

type UpdateMessageRequest struct {
	Content string `json:"content"`

	EncryptionVersion int     `json:"encryption_version"`
	Ciphertext        *string `json:"ciphertext,omitempty"`
	SenderDeviceID    *string `json:"sender_device_id,omitempty"`
	E2EEMetadata      *string `json:"e2ee_metadata,omitempty"`
}

func (r *UpdateMessageRequest) Validate() error {
	if r.EncryptionVersion == 1 {
		if r.Ciphertext == nil || *r.Ciphertext == "" {
			return fmt.Errorf("ciphertext is required for encrypted messages")
		}
		// The edit overwrites the row's sender_device_id with whatever it carries, and recipients
		// select the decryption session by that id — omitting it here nulls a good one and leaves a
		// message nobody can read. Create has always demanded it.
		if r.SenderDeviceID == nil || *r.SenderDeviceID == "" {
			return fmt.Errorf("sender_device_id is required for encrypted messages")
		}
		return nil
	}

	r.Content = strings.TrimSpace(r.Content)
	contentLen := utf8.RuneCountInString(r.Content)
	if contentLen < 1 {
		return fmt.Errorf("message content is required")
	}
	if contentLen > MaxMessageLength {
		return fmt.Errorf("message content must be at most %d characters", MaxMessageLength)
	}
	return nil
}
