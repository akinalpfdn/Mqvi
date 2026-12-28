package services

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime/multipart"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/pkg/imageinfo"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
)

// StickerHub tells the user's own devices.
type StickerHub interface {
	BroadcastToUser(userID string, event ws.Event)
}

// StickerService is a user's own sticker packs. Sending one is part of the message services; this only decides what a
// user keeps. Addresses come back signed.
type StickerService interface {
	List(ctx context.Context, userID string) (*models.StickerLibrary, error)
	CreatePack(ctx context.Context, userID, name string) (*models.StickerPack, error)
	RenamePack(ctx context.Context, userID, packID, name string) error
	DeletePack(ctx context.Context, userID, packID string) error
	OrderPacks(ctx context.Context, userID string, packIDs []string) error

	Upload(ctx context.Context, userID, packID string, picture io.Reader) (*models.Sticker, error)
	// SaveFromMessage keeps the sticker of a message the user can read.
	SaveFromMessage(ctx context.Context, userID, packID string, source models.StickerSource) (*models.Sticker, error)
	MoveSticker(ctx context.Context, userID, fromPackID, toPackID, stickerID string) error
	OrderStickers(ctx context.Context, userID, packID string, stickerIDs []string) error
	RemoveSticker(ctx context.Context, userID, packID, stickerID string) error
}

type stickerService struct {
	repo         repository.StickerRepository
	permResolver ChannelPermResolver
	pipeline     UploadPipeline
	hub          StickerHub
	urlSigner    FileURLSigner
}

func NewStickerService(repo repository.StickerRepository, permResolver ChannelPermResolver, pipeline UploadPipeline, hub StickerHub, urlSigner FileURLSigner) StickerService {
	return &stickerService{repo: repo, permResolver: permResolver, pipeline: pipeline, hub: hub, urlSigner: urlSigner}
}

// changed tells every device of the user to read the packs again, when the write went through.
func (s *stickerService) changed(userID string, err error) error {
	if err == nil {
		s.hub.BroadcastToUser(userID, ws.Event{Op: ws.OpStickersChanged})
	}
	return err
}

func (s *stickerService) kept(userID string, sticker *models.Sticker, err error) (*models.Sticker, error) {
	if s.changed(userID, err) != nil {
		return nil, err
	}
	sticker.FileURL = s.urlSigner.SignURL(sticker.FileURL)
	return sticker, nil
}

func (s *stickerService) List(ctx context.Context, userID string) (*models.StickerLibrary, error) {
	library, err := s.repo.List(ctx, userID)
	if err != nil {
		return nil, err
	}
	for _, pack := range library.Packs {
		for i := range pack.Stickers {
			pack.Stickers[i].FileURL = s.urlSigner.SignURL(pack.Stickers[i].FileURL)
		}
	}
	return library, nil
}

func (s *stickerService) CreatePack(ctx context.Context, userID, name string) (*models.StickerPack, error) {
	name, err := models.CleanStickerPackName(name)
	if err != nil {
		return nil, fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error())
	}
	pack, err := s.repo.CreatePack(ctx, userID, name)
	return pack, s.changed(userID, err)
}

func (s *stickerService) RenamePack(ctx context.Context, userID, packID, name string) error {
	name, err := models.CleanStickerPackName(name)
	if err != nil {
		return fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error())
	}
	return s.changed(userID, s.repo.RenamePack(ctx, userID, packID, name))
}

func (s *stickerService) DeletePack(ctx context.Context, userID, packID string) error {
	return s.changed(userID, s.repo.DeletePack(ctx, userID, packID))
}

func (s *stickerService) OrderPacks(ctx context.Context, userID string, packIDs []string) error {
	return s.changed(userID, s.repo.OrderPacks(ctx, userID, packIDs))
}

func (s *stickerService) MoveSticker(ctx context.Context, userID, fromPackID, toPackID, stickerID string) error {
	return s.changed(userID, s.repo.MoveSticker(ctx, userID, fromPackID, toPackID, stickerID))
}

func (s *stickerService) OrderStickers(ctx context.Context, userID, packID string, stickerIDs []string) error {
	return s.changed(userID, s.repo.OrderStickers(ctx, userID, packID, stickerIDs))
}

func (s *stickerService) RemoveSticker(ctx context.Context, userID, packID, stickerID string) error {
	return s.changed(userID, s.repo.RemoveSticker(ctx, userID, packID, stickerID))
}

func (s *stickerService) Upload(ctx context.Context, userID, packID string, picture io.Reader) (*models.Sticker, error) {
	// Before any byte is read or scanned.
	if err := s.repo.OwnsPack(ctx, userID, packID); err != nil {
		return nil, err
	}
	data, err := io.ReadAll(io.LimitReader(picture, models.MaxAnimatedStickerBytes+1))
	if err != nil {
		return nil, fmt.Errorf("%w: failed to read the picture", pkg.ErrBadRequest)
	}
	info, err := checkSticker(data)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(data)
	hash := hex.EncodeToString(digest[:])

	sticker, err := s.repo.KeepByHash(ctx, userID, packID, hash)
	if errors.Is(err, pkg.ErrNotFound) {
		sticker, err = s.store(ctx, userID, packID, hash, data, info)
	}
	return s.kept(userID, sticker, err)
}

// checkSticker reads what the picture is from its bytes and applies the limits.
func checkSticker(data []byte) (imageinfo.Info, error) {
	tooLarge := func(limit int) error {
		return pkg.WithCode(fmt.Errorf("%w: a sticker of this kind may have at most %d KB", pkg.ErrBadRequest, limit>>10), pkg.CodeStickerTooLarge)
	}
	if len(data) > models.MaxAnimatedStickerBytes {
		return imageinfo.Info{}, tooLarge(models.MaxAnimatedStickerBytes)
	}
	info, err := imageinfo.Inspect(data)
	if err != nil {
		return info, pkg.WithCode(fmt.Errorf("%w: a sticker must be a PNG, GIF or WebP picture", pkg.ErrBadRequest), pkg.CodeStickerInvalidImage)
	}
	switch {
	case !info.Animated() && len(data) > models.MaxStickerBytes:
		return info, tooLarge(models.MaxStickerBytes)
	case max(info.Width, info.Height) > models.MaxStickerEdge || min(info.Width, info.Height) < models.MinStickerEdge:
		return info, pkg.WithCode(fmt.Errorf("%w: a sticker must be %d to %d pixels on each side", pkg.ErrBadRequest, models.MinStickerEdge, models.MaxStickerEdge), pkg.CodeStickerDimensions)
	case info.Duration > models.MaxStickerDuration || info.Frames > models.MaxStickerFrames:
		return info, pkg.WithCode(fmt.Errorf("%w: a sticker may run at most %s", pkg.ErrBadRequest, models.MaxStickerDuration), pkg.CodeStickerTooLong)
	}
	return info, nil
}

// pictureFile gives the upload pipeline a picture that is already in memory.
type pictureFile struct{ *bytes.Reader }

func (pictureFile) Close() error { return nil }

// store scans and writes the file, then its row. The file goes again unless the row took it.
func (s *stickerService) store(ctx context.Context, userID, packID, hash string, data []byte, info imageinfo.Info) (*models.Sticker, error) {
	id, err := newStickerID()
	if err != nil {
		return nil, err
	}
	// The name and type a client gives are not used: the extension decides what the file is served as.
	header := &multipart.FileHeader{Filename: "sticker" + info.Ext, Size: int64(len(data))}
	// By the first characters of a random id, so that no directory holds every sticker.
	saved, err := s.pipeline.Store(ctx, files.KindSticker, id[:2], pictureFile{bytes.NewReader(data)}, header, models.MaxAnimatedStickerBytes)
	if err != nil {
		return nil, err
	}
	sticker, stored, err := s.repo.KeepNew(ctx, userID, packID, &models.StickerFile{
		ID: id, SHA256: hash, FileURL: saved.RelativeURL, FileSize: saved.Size, MimeType: info.MIME,
		Width: info.Width, Height: info.Height, Animated: info.Animated(),
	})
	if !stored {
		s.pipeline.DeleteFromURL(saved.RelativeURL)
	}
	return sticker, err
}

func newStickerID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("make a sticker id: %w", err)
	}
	return hex.EncodeToString(b), nil
}

func (s *stickerService) SaveFromMessage(ctx context.Context, userID, packID string, source models.StickerSource) (*models.Sticker, error) {
	stickerID, err := s.received(ctx, userID, source)
	if err != nil {
		return nil, err
	}
	sticker, err := s.repo.Keep(ctx, userID, packID, stickerID)
	return s.kept(userID, sticker, err)
}

// received is the sticker of a message the user can read. A message that is missing, out of reach or no sticker gets one
// answer.
func (s *stickerService) received(ctx context.Context, userID string, source models.StickerSource) (string, error) {
	switch source.Kind {
	case models.StickerSourceDM:
		return s.repo.DMMessageSticker(ctx, userID, source.MessageID)
	case models.StickerSourceGroup:
		return s.repo.GroupMessageSticker(ctx, userID, source.MessageID)
	case models.StickerSourceChannel:
		stickerID, channelID, err := s.repo.ChannelMessageSticker(ctx, source.MessageID)
		if err != nil {
			return "", err
		}
		perms, err := s.permResolver.ResolveChannelPermissions(ctx, userID, channelID)
		if err != nil && !errors.Is(err, pkg.ErrNotFound) {
			return "", fmt.Errorf("failed to resolve channel permissions: %w", err)
		}
		if err != nil || !hasAllPermissions(perms, models.PermViewChannel|models.PermReadMessages) {
			return "", fmt.Errorf("%w: sticker not found", pkg.ErrNotFound)
		}
		return stickerID, nil
	}
	return "", fmt.Errorf("%w: unknown message kind", pkg.ErrBadRequest)
}
