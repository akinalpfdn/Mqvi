package models

import (
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// StickerText is the stored text of a sticker message: what an app from before stickers, a notification or a list shows.
// Apps that know stickers go by the sticker fields.
const StickerText = "Sticker"

// Sticker limits. Pixels, bytes, frames and time bound what a viewer has to decode; the counts bound what one account keeps.
const (
	MaxStickerEdge          = 512
	MinStickerEdge          = 16
	MaxStickerBytes         = 512 << 10
	MaxAnimatedStickerBytes = 1 << 20
	MaxStickerDuration      = 10 * time.Second
	MaxStickerFrames        = 600
	MaxStickerPacks         = 20
	MaxStickersPerUser      = 2000
	MaxStickerPackName      = 32
	MaxRecentStickers       = 30
	// MaxOutgoingStickers and OutgoingStickerLife bound what a user can send without keeping it.
	MaxOutgoingStickers = 30
	OutgoingStickerLife = 7 * 24 * time.Hour
)

// StickerFile is a stored sticker picture, shared by everyone who keeps it.
type StickerFile struct {
	ID         string
	SHA256     string
	FileURL    string
	FileSize   int64
	MimeType   string
	Width      int
	Height     int
	Animated   bool
	UploadedBy string
}

// Sticker is a sticker as its keeper's picker shows it.
type Sticker struct {
	ID       string `json:"id"`
	FileURL  string `json:"file_url"`
	Width    int    `json:"width"`
	Height   int    `json:"height"`
	Animated bool   `json:"animated"`
	// SHA256 is of the picture's bytes: a client importing pictures sees which ones the user keeps already.
	SHA256 string `json:"sha256"`
}

// StickerPack is a group of stickers its user saved. One can be in several packs, or in none.
type StickerPack struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	StickerIDs []string `json:"sticker_ids"`
}

// StickerLibrary is what a user saved, or what of it changed since a revision the asker has. Recent holds ids of saved
// stickers, last used first.
type StickerLibrary struct {
	Revision int64 `json:"revision"`
	// Full: Stickers and Packs hold everything. Else only what was added or changed since, Gone what went, and the asker
	// keeps its copy of the rest, the packs in PackOrder.
	Full bool `json:"full"`
	// Stickers are the saved ones, newest first.
	Stickers  []Sticker     `json:"stickers"`
	Gone      []string      `json:"gone"`
	PackOrder []string      `json:"pack_order"`
	Packs     []StickerPack `json:"packs"`
	Recent    []string      `json:"recent"`
	Limits    StickerLimits `json:"limits"`
}

// StickerChange is one write to what a user saved. A client that has revision From and makes the same change to its copy has To;
// one with another revision asks for what it missed. From equals To when there was nothing to change.
type StickerChange struct {
	From    int64        `json:"from"`
	To      int64        `json:"to"`
	Pack    *StickerPack `json:"pack,omitempty"`
	Sticker *Sticker     `json:"sticker,omitempty"`
}

// StickerLimits lets a client tell what will be refused before it uploads.
type StickerLimits struct {
	MaxEdge          int   `json:"max_edge"`
	MinEdge          int   `json:"min_edge"`
	MaxBytes         int64 `json:"max_bytes"`
	MaxAnimatedBytes int64 `json:"max_animated_bytes"`
	MaxDurationMs    int64 `json:"max_duration_ms"`
	MaxPacks         int   `json:"max_packs"`
	MaxPerUser       int   `json:"max_per_user"`
}

// CurrentStickerLimits are the limits this server applies.
func CurrentStickerLimits() StickerLimits {
	return StickerLimits{
		MaxEdge: MaxStickerEdge, MinEdge: MinStickerEdge,
		MaxBytes: MaxStickerBytes, MaxAnimatedBytes: MaxAnimatedStickerBytes, MaxDurationMs: MaxStickerDuration.Milliseconds(),
		MaxPacks: MaxStickerPacks, MaxPerUser: MaxStickersPerUser,
	}
}

// MessageSticker is the sticker a message is. Removed: an admin took it down, and it has no address for who reads the message.
type MessageSticker struct {
	ID       string `json:"id"`
	FileURL  string `json:"file_url"`
	Width    int    `json:"width"`
	Height   int    `json:"height"`
	Animated bool   `json:"animated"`
	Removed  bool   `json:"removed"`
}

// StickerSource names the message a sticker is saved from.
type StickerSource struct {
	Kind      string `json:"kind"`
	MessageID string `json:"message_id"`
}

const (
	StickerSourceChannel = "channel"
	StickerSourceDM      = "dm"
	StickerSourceGroup   = "group"
)

// CleanStickerPackName trims a pack name and checks it.
func CleanStickerPackName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if !utf8.ValidString(name) || strings.ContainsFunc(name, unicode.IsControl) {
		return "", errors.New("pack name has characters that cannot be used")
	}
	if n := utf8.RuneCountInString(name); n < 1 || n > MaxStickerPackName {
		return "", fmt.Errorf("pack name must be 1 to %d characters", MaxStickerPackName)
	}
	return name, nil
}

// stickerMessageText is the text to store for a send that names a sticker, which has to be all the message is.
func stickerMessageText(stickerID, content string, hasFiles bool, encryptionVersion int) (string, error) {
	switch {
	case len(stickerID) > 64:
		return "", errors.New("invalid sticker_id")
	case strings.TrimSpace(content) != "" || hasFiles:
		return "", errors.New("a sticker cannot be sent with text or files")
	case encryptionVersion != 0:
		return "", errors.New("a sticker cannot be sent encrypted")
	}
	return StickerText, nil
}
