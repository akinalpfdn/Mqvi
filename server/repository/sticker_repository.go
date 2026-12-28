package repository

import (
	"context"
	"time"

	"github.com/akinalp/mqvi/models"
)

// StickerRepository keeps each user's packs. Every write names the user and touches only what that user owns; what
// somebody else owns is pkg.ErrNotFound, like what does not exist.
type StickerRepository interface {
	List(ctx context.Context, userID string) (*models.StickerLibrary, error)

	CreatePack(ctx context.Context, userID, name string) (*models.StickerPack, error)
	RenamePack(ctx context.Context, userID, packID, name string) error
	DeletePack(ctx context.Context, userID, packID string) error
	// OrderPacks wants every pack of the user, each once; pkg.ErrConflict when the set has changed.
	OrderPacks(ctx context.Context, userID string, packIDs []string) error
	OwnsPack(ctx context.Context, userID, packID string) error

	// KeepByHash adds an already stored picture to a pack. pkg.ErrNotFound when no such picture is stored.
	KeepByHash(ctx context.Context, userID, packID, sha256 string) (*models.Sticker, error)
	// KeepNew stores a picture's row and adds it to a pack. When the same picture was stored meanwhile, that one is used:
	// stored is then false and the caller's file belongs to nobody.
	KeepNew(ctx context.Context, userID, packID string, file *models.StickerFile) (sticker *models.Sticker, stored bool, err error)
	// Keep adds a sticker known by its id to a pack. A sticker already in the pack is answered again, uncharged.
	Keep(ctx context.Context, userID, packID, stickerID string) (*models.Sticker, error)
	MoveSticker(ctx context.Context, userID, fromPackID, toPackID, stickerID string) error
	// OrderStickers wants every sticker of the pack, each once; pkg.ErrConflict when the set has changed.
	OrderStickers(ctx context.Context, userID, packID string, stickerIDs []string) error
	RemoveSticker(ctx context.Context, userID, packID, stickerID string) error

	// ChannelMessageSticker answers a channel message's sticker and channel; whether the asker may read that channel is
	// the caller's to check. The DM and group ones answer participants only.
	ChannelMessageSticker(ctx context.Context, messageID string) (stickerID, channelID string, err error)
	DMMessageSticker(ctx context.Context, userID, messageID string) (string, error)
	GroupMessageSticker(ctx context.Context, userID, messageID string) (string, error)
}

// UnusedStickerSweeper drops the rows of pictures that nobody keeps and no message shows. Their files are then orphans.
type UnusedStickerSweeper interface {
	DeleteUnused(ctx context.Context, storedBefore time.Time) (int64, error)
}
