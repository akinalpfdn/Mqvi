package repository

import (
	"context"
	"time"

	"github.com/akinalp/mqvi/models"
)

// StickerRepository keeps the stickers each user saved, and the packs that group them. Every write names the user and
// touches only what that user owns; what somebody else owns is pkg.ErrNotFound, like what does not exist.
type StickerRepository interface {
	// List answers what changed after a revision; 0, or one this library never had, answers everything.
	List(ctx context.Context, userID string, since int64) (*models.StickerLibrary, error)
	// Change runs writes of one user in one transaction, through the repository it hands over, and tells the library's
	// revision before and after them.
	Change(ctx context.Context, userID string, write func(repo StickerRepository) error) (from, to int64, err error)

	CreatePack(ctx context.Context, userID, name string) (*models.StickerPack, error)
	RenamePack(ctx context.Context, userID, packID, name string) error
	// DeletePack leaves its stickers saved.
	DeletePack(ctx context.Context, userID, packID string) error
	// OrderPacks wants every pack of the user, each once; pkg.ErrConflict when the set has changed.
	OrderPacks(ctx context.Context, userID string, packIDs []string) error
	OwnsPack(ctx context.Context, userID, packID string) error

	// KeepByHash saves an already stored picture, and puts it into a pack unless packID is empty. pkg.ErrNotFound when no
	// such picture is stored. One saved already, or in the pack already, is answered again and changes nothing.
	KeepByHash(ctx context.Context, userID, packID, sha256 string) (*models.Sticker, error)
	// KeepNew stores a picture's row and does the same. When the same picture was stored meanwhile, that one is used:
	// stored is then false and the caller's file belongs to nobody.
	KeepNew(ctx context.Context, userID, packID string, file *models.StickerFile) (sticker *models.Sticker, stored bool, err error)
	// Keep saves a sticker known by its id.
	Keep(ctx context.Context, userID, stickerID string) (*models.Sticker, error)
	// Unsave takes stickers out of what the user saved and out of every pack. Ones that are not saved are passed over.
	Unsave(ctx context.Context, userID string, stickerIDs []string) error
	// AddToPack puts saved stickers at the end of a pack, in the order given. Ones that are not saved, or in it already,
	// are passed over. TakeFromPack leaves them saved.
	AddToPack(ctx context.Context, userID, packID string, stickerIDs []string) error
	TakeFromPack(ctx context.Context, userID, packID string, stickerIDs []string) error
	// SendByHash and SendNew are the same for a picture the user sends without keeping it: a message may then carry it, for
	// models.OutgoingStickerLife at most. Only the newest models.MaxOutgoingStickers stay.
	SendByHash(ctx context.Context, userID, sha256 string) (*models.Sticker, error)
	SendNew(ctx context.Context, userID string, file *models.StickerFile) (sticker *models.Sticker, stored bool, err error)
	// OrderStickers wants every sticker of the pack, each once; pkg.ErrConflict when the set has changed.
	OrderStickers(ctx context.Context, userID, packID string, stickerIDs []string) error

	// ChannelMessageSticker answers a channel message's sticker and channel; whether the asker may read that channel is
	// the caller's to check. The DM and group ones answer participants only.
	ChannelMessageSticker(ctx context.Context, messageID string) (stickerID, channelID string, err error)
	DMMessageSticker(ctx context.Context, userID, messageID string) (string, error)
	GroupMessageSticker(ctx context.Context, userID, messageID string) (string, error)
}

// UnusedStickerSweeper drops the rows of pictures that nobody keeps and no message shows. Their files are then orphans.
type UnusedStickerSweeper interface {
	DeleteUnused(ctx context.Context, storedBefore time.Time) (int64, error)
	// ExpireOutgoing takes back the right to send what was handed over before then, and its charge.
	ExpireOutgoing(ctx context.Context, before time.Time) error
}
