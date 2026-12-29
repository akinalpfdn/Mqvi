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

// StickerService is the stickers a user saved, and the packs that group them. Sending one is part of the message services; this only decides what a
// user keeps. Addresses come back signed.
type StickerService interface {
	// List answers what changed since a revision the asker has, or everything for 0.
	List(ctx context.Context, userID string, since int64) (*models.StickerLibrary, error)
	CreatePack(ctx context.Context, userID, name string) (models.StickerChange, error)
	RenamePack(ctx context.Context, userID, packID, name string) (models.StickerChange, error)
	DeletePack(ctx context.Context, userID, packID string) (models.StickerChange, error)
	OrderPacks(ctx context.Context, userID string, packIDs []string) (models.StickerChange, error)

	// Upload saves a picture, and puts it into a pack unless packID is empty.
	Upload(ctx context.Context, userID, packID string, picture io.Reader) (models.StickerChange, error)
	// UploadToSend takes a picture that goes into a message and is not saved.
	UploadToSend(ctx context.Context, userID string, picture io.Reader) (*models.Sticker, error)
	// SaveFromMessage saves the sticker of a message the user can read.
	SaveFromMessage(ctx context.Context, userID string, source models.StickerSource) (models.StickerChange, error)
	// Unsave takes stickers away, out of every pack too.
	Unsave(ctx context.Context, userID string, stickerIDs []string) (models.StickerChange, error)
	AddToPack(ctx context.Context, userID, packID string, stickerIDs []string) (models.StickerChange, error)
	// TakeFromPack leaves them saved.
	TakeFromPack(ctx context.Context, userID, packID string, stickerIDs []string) (models.StickerChange, error)
	OrderStickers(ctx context.Context, userID, packID string, stickerIDs []string) (models.StickerChange, error)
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

// change runs one write and tells every device of the user which revisions it took the packs through. The one that asked
// learns it from the answer.
func (s *stickerService) change(ctx context.Context, userID string, write func(repo repository.StickerRepository) error) (models.StickerChange, error) {
	from, to, err := s.repo.Change(ctx, userID, write)
	if err != nil {
		return models.StickerChange{}, err
	}
	if from != to {
		s.hub.BroadcastToUser(userID, ws.Event{Op: ws.OpStickersChanged, Data: ws.StickersChangedData{From: from, To: to}})
	}
	return models.StickerChange{From: from, To: to}, nil
}

func (s *stickerService) List(ctx context.Context, userID string, since int64) (*models.StickerLibrary, error) {
	library, err := s.repo.List(ctx, userID, since)
	if err != nil {
		return nil, err
	}
	for i := range library.Stickers {
		library.Stickers[i].FileURL = s.urlSigner.SignURL(library.Stickers[i].FileURL)
	}
	return library, nil
}

func (s *stickerService) CreatePack(ctx context.Context, userID, name string) (models.StickerChange, error) {
	name, err := models.CleanStickerPackName(name)
	if err != nil {
		return models.StickerChange{}, fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error())
	}
	var pack *models.StickerPack
	change, err := s.change(ctx, userID, func(repo repository.StickerRepository) (err error) {
		pack, err = repo.CreatePack(ctx, userID, name)
		return err
	})
	change.Pack = pack
	return change, err
}

func (s *stickerService) RenamePack(ctx context.Context, userID, packID, name string) (models.StickerChange, error) {
	name, err := models.CleanStickerPackName(name)
	if err != nil {
		return models.StickerChange{}, fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error())
	}
	return s.change(ctx, userID, func(repo repository.StickerRepository) error { return repo.RenamePack(ctx, userID, packID, name) })
}

func (s *stickerService) DeletePack(ctx context.Context, userID, packID string) (models.StickerChange, error) {
	return s.change(ctx, userID, func(repo repository.StickerRepository) error { return repo.DeletePack(ctx, userID, packID) })
}

func (s *stickerService) OrderPacks(ctx context.Context, userID string, packIDs []string) (models.StickerChange, error) {
	return s.change(ctx, userID, func(repo repository.StickerRepository) error { return repo.OrderPacks(ctx, userID, packIDs) })
}

func (s *stickerService) Unsave(ctx context.Context, userID string, stickerIDs []string) (models.StickerChange, error) {
	return s.change(ctx, userID, func(repo repository.StickerRepository) error { return repo.Unsave(ctx, userID, stickerIDs) })
}

func (s *stickerService) AddToPack(ctx context.Context, userID, packID string, stickerIDs []string) (models.StickerChange, error) {
	return s.change(ctx, userID, func(repo repository.StickerRepository) error {
		return repo.AddToPack(ctx, userID, packID, stickerIDs)
	})
}

func (s *stickerService) TakeFromPack(ctx context.Context, userID, packID string, stickerIDs []string) (models.StickerChange, error) {
	return s.change(ctx, userID, func(repo repository.StickerRepository) error {
		return repo.TakeFromPack(ctx, userID, packID, stickerIDs)
	})
}

func (s *stickerService) OrderStickers(ctx context.Context, userID, packID string, stickerIDs []string) (models.StickerChange, error) {
	return s.change(ctx, userID, func(repo repository.StickerRepository) error {
		return repo.OrderStickers(ctx, userID, packID, stickerIDs)
	})
}

// kept is the answer to a sticker that was saved.
func (s *stickerService) kept(change models.StickerChange, sticker *models.Sticker, err error) (models.StickerChange, error) {
	if err != nil {
		return models.StickerChange{}, err
	}
	sticker.FileURL = s.urlSigner.SignURL(sticker.FileURL)
	change.Sticker = sticker
	return change, nil
}

func (s *stickerService) Upload(ctx context.Context, userID, packID string, picture io.Reader) (models.StickerChange, error) {
	// Before any byte is read or scanned.
	if packID != "" {
		if err := s.repo.OwnsPack(ctx, userID, packID); err != nil {
			return models.StickerChange{}, err
		}
	}
	var change models.StickerChange
	sticker, err := s.take(ctx, picture,
		func(hash string) (sticker *models.Sticker, err error) {
			change, err = s.change(ctx, userID, func(repo repository.StickerRepository) (err error) {
				sticker, err = repo.KeepByHash(ctx, userID, packID, hash)
				return err
			})
			return sticker, err
		},
		func(file *models.StickerFile) (sticker *models.Sticker, stored bool, err error) {
			change, err = s.change(ctx, userID, func(repo repository.StickerRepository) (err error) {
				sticker, stored, err = repo.KeepNew(ctx, userID, packID, file)
				return err
			})
			// Rolled back at the commit, the row did not take the file.
			return sticker, stored && err == nil, err
		})
	return s.kept(change, sticker, err)
}

func (s *stickerService) UploadToSend(ctx context.Context, userID string, picture io.Reader) (*models.Sticker, error) {
	sticker, err := s.take(ctx, picture,
		func(hash string) (*models.Sticker, error) { return s.repo.SendByHash(ctx, userID, hash) },
		func(file *models.StickerFile) (*models.Sticker, bool, error) {
			return s.repo.SendNew(ctx, userID, file)
		})
	if err != nil {
		return nil, err
	}
	sticker.FileURL = s.urlSigner.SignURL(sticker.FileURL)
	return sticker, nil
}

// take reads and checks a picture, then hands it on: known when these bytes are stored already, else fresh with its new file.
func (s *stickerService) take(ctx context.Context, picture io.Reader, known func(hash string) (*models.Sticker, error),
	fresh func(file *models.StickerFile) (*models.Sticker, bool, error)) (*models.Sticker, error) {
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

	sticker, err := known(hash)
	if errors.Is(err, pkg.ErrNotFound) {
		return s.store(ctx, hash, data, info, fresh)
	}
	return sticker, err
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
func (s *stickerService) store(ctx context.Context, hash string, data []byte, info imageinfo.Info,
	fresh func(file *models.StickerFile) (*models.Sticker, bool, error)) (*models.Sticker, error) {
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
	sticker, stored, err := fresh(&models.StickerFile{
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

func (s *stickerService) SaveFromMessage(ctx context.Context, userID string, source models.StickerSource) (models.StickerChange, error) {
	stickerID, err := s.received(ctx, userID, source)
	if err != nil {
		return models.StickerChange{}, err
	}
	var sticker *models.Sticker
	change, err := s.change(ctx, userID, func(repo repository.StickerRepository) (err error) {
		sticker, err = repo.Keep(ctx, userID, stickerID)
		return err
	})
	return s.kept(change, sticker, err)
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
