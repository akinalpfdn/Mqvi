package models

import "time"

type GroupMessage struct {
	Author      GroupProfile      `json:"author"`
	ID          string            `json:"id"`
	GroupID     string            `json:"group_id"`
	Seq         int64             `json:"seq"`
	UserID      string            `json:"user_id"`
	Kind        string            `json:"kind"`
	Content     string            `json:"content"`
	Pinned      bool              `json:"pinned"`
	CreatedAt   time.Time         `json:"created_at"`
	EditedAt    *time.Time        `json:"edited_at,omitempty"`
	Reply       *GroupQuote       `json:"reply,omitempty"`
	Attachments []GroupAttachment `json:"attachments"`
	Reactions   []GroupReaction   `json:"reactions"`
	// Sticker: see Message.Sticker.
	Sticker *MessageSticker `json:"sticker,omitempty"`
}

type GroupQuote struct {
	Author  GroupProfile `json:"author"`
	ID      string       `json:"id"`
	UserID  string       `json:"user_id"`
	Content string       `json:"content"`
	Deleted bool         `json:"deleted"`
	Sticker bool         `json:"sticker,omitempty"`
}

type GroupAttachment struct {
	Filename string `json:"filename"`
	FileURL  string `json:"file_url"`
	FileSize int64  `json:"file_size"`
	MimeType string `json:"mime_type"`
}

type GroupReaction struct {
	Emoji  string `json:"emoji"`
	UserID string `json:"user_id"`
}

type GroupReceipt struct {
	UserID    string `json:"user_id"`
	StartSeq  int64  `json:"start_seq"`
	Delivered int64  `json:"delivered_seq"`
	Read      int64  `json:"read_seq"`
}

type GroupHistory struct {
	MembershipID string         `json:"membership_id"`
	Messages     []GroupMessage `json:"messages"`
	Receipts     []GroupReceipt `json:"receipts"`
	More         bool           `json:"more"`
}

type GroupPageQuery struct {
	Before, After int64
	Search        string
	Pinned        bool
}

type SendGroupMessage struct {
	MembershipID string `json:"membership_id"`
	ClientNonce  string `json:"client_nonce"`
	Content      string `json:"content"`
	ReplyTo      string `json:"reply_to"`
	// StickerID: see CreateMessageRequest.StickerID.
	StickerID string `json:"sticker_id"`
}

// GroupMention names a member that a previewed message mentions. A deleted account comes without its names.
type GroupMention struct {
	ID          string  `json:"id"`
	Username    string  `json:"username"`
	DisplayName *string `json:"display_name"`
	DeletedAt   *string `json:"deleted_at,omitempty"`
}

type GroupPreview struct {
	AuthorName string    `json:"author_name,omitempty"`
	Seq        int64     `json:"seq"`
	UserID     string    `json:"user_id"`
	Content    string    `json:"content"`
	Kind       string    `json:"kind"`
	CreatedAt  time.Time `json:"created_at"`
	Sticker    bool      `json:"sticker,omitempty"`
	// Mentions: the current members the content mentions, for a list that holds no roster.
	Mentions []GroupMention `json:"mentions,omitempty"`
}
