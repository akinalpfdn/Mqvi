package services

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
)

// StickerModerationHub tells everybody that a picture is gone, and its keepers that their stickers changed.
type StickerModerationHub interface {
	StickerHub
	BroadcastToAll(event ws.Event)
}

// CleanupExecutor deletes files after their rows are gone, and queues what the disk refuses.
type CleanupExecutor interface {
	Execute(plan *CleanupPlan)
}

// StickerFileCopier gives a stored file a second place. The error wraps os.ErrNotExist when there is no such file.
type StickerFileCopier interface {
	CopyFile(storedURL string, kind files.Kind, scopeID string) (string, error)
}

// StickerModerationLogger writes down what an admin did.
type StickerModerationLogger interface {
	Log(level models.LogLevel, category models.LogCategory, userID, serverID *string, message string, metadata map[string]string)
}

// StickerModerationService is the admin's side of stickers: one picture taken from everybody, seen by admins only, and put
// back or deleted for good.
type StickerModerationService interface {
	ReportedUsage(ctx context.Context, reportID string) (*models.StickerUsage, error)
	// RemoveReported takes a report's sticker from everyone who keeps it, blocks the same file and resolves the report. The
	// picture moves to where only admins open it. Done twice it changes nothing more.
	RemoveReported(ctx context.Context, reportID, adminID string) error
	ListRemoved(ctx context.Context, limit, offset int) ([]models.RemovedSticker, int, error)
	// Restore undoes a removal in the messages. Who had the sticker saved has to save it again.
	Restore(ctx context.Context, stickerID, adminID string) error
	// Purge deletes a removed sticker's picture. The same file stays blocked.
	Purge(ctx context.Context, stickerID, adminID string) error
}

type stickerModerationService struct {
	repo      repository.StickerModerationRepository
	copier    StickerFileCopier
	cleanup   CleanupExecutor
	hub       StickerModerationHub
	urlSigner FileURLSigner
	appLog    StickerModerationLogger
}

func NewStickerModerationService(repo repository.StickerModerationRepository, copier StickerFileCopier, cleanup CleanupExecutor,
	hub StickerModerationHub, urlSigner FileURLSigner, appLog StickerModerationLogger) StickerModerationService {
	return &stickerModerationService{repo: repo, copier: copier, cleanup: cleanup, hub: hub, urlSigner: urlSigner, appLog: appLog}
}

func (s *stickerModerationService) ReportedUsage(ctx context.Context, reportID string) (*models.StickerUsage, error) {
	return s.repo.ReportedUsage(ctx, reportID)
}

// A move is a copy, the row, then the old file. Each copy has a name of its own, so whoever loses a race deletes only the
// copy they made. A copy or an old file left by a crash is no row's, and the nightly orphan walk takes it.

// moveAttempts bounds how often a move starts over because another admin moved the sticker meanwhile.
const moveAttempts = 5

func (s *stickerModerationService) RemoveReported(ctx context.Context, reportID, adminID string) error {
	var err error
	for range moveAttempts {
		if err = s.removeReported(ctx, reportID, adminID); !errors.Is(err, repository.ErrStickerMoved) {
			break
		}
	}
	if err != nil {
		return fmt.Errorf("remove the sticker of report %s: %w", reportID, err)
	}
	return nil
}

func (s *stickerModerationService) removeReported(ctx context.Context, reportID, adminID string) error {
	sticker, err := s.repo.Reported(ctx, reportID)
	if err != nil {
		return err
	}
	var kept models.StickerCopy
	if !sticker.Removed {
		kept.Of = sticker.FileURL
		kept.URL, err = s.copier.CopyFile(sticker.FileURL, files.KindRemovedSticker, sticker.ID[:2])
		// Without a file there is nothing to look at later, and it is taken down all the same.
		kept.FileGone = errors.Is(err, os.ErrNotExist)
		if err != nil && !kept.FileGone {
			return fmt.Errorf("keep the picture: %w", err)
		}
	}
	removal, err := s.repo.RemoveReported(ctx, reportID, adminID, kept)
	if err != nil {
		s.deleteFile(kept.URL)
		return err
	}
	if !removal.Done {
		s.deleteFile(kept.URL)
		return nil
	}
	s.deleteFile(removal.FileURL)
	s.hub.BroadcastToAll(ws.Event{Op: ws.OpStickerRemoved, Data: ws.StickerModeratedData{StickerID: sticker.ID}})
	for user, change := range removal.Changes {
		s.hub.BroadcastToUser(user, ws.Event{Op: ws.OpStickersChanged, Data: ws.StickersChangedData{From: change.From, To: change.To}})
	}
	s.log(adminID, "sticker removed everywhere", map[string]string{
		"sticker_id": sticker.ID, "report_id": reportID,
		"kept_by": strconv.Itoa(removal.Usage.KeptBy), "messages": strconv.Itoa(removal.Usage.Messages),
	})
	return nil
}

func (s *stickerModerationService) ListRemoved(ctx context.Context, limit, offset int) ([]models.RemovedSticker, int, error) {
	stickers, total, err := s.repo.ListRemoved(ctx, limit, offset)
	for i := range stickers {
		stickers[i].FileURL = s.urlSigner.SignURL(stickers[i].FileURL)
	}
	return stickers, total, err
}

func (s *stickerModerationService) Restore(ctx context.Context, stickerID, adminID string) error {
	restored, err := s.copyRemoved(ctx, stickerID)
	if err != nil {
		return fmt.Errorf("restore sticker %s: %w", stickerID, err)
	}
	kept, err := s.repo.Restore(ctx, stickerID, restored)
	if err != nil {
		s.deleteFile(restored)
		return fmt.Errorf("restore sticker %s: %w", stickerID, err)
	}
	s.deleteFile(kept)
	s.hub.BroadcastToAll(ws.Event{Op: ws.OpStickerRestored, Data: ws.StickerModeratedData{StickerID: stickerID}})
	s.log(adminID, "sticker restored", map[string]string{"sticker_id": stickerID})
	return nil
}

// copyRemoved puts a removed sticker's picture back among the others, and answers its new address.
func (s *stickerModerationService) copyRemoved(ctx context.Context, stickerID string) (string, error) {
	missing := ""
	for range moveAttempts {
		kept, err := s.repo.RemovedFile(ctx, stickerID)
		if err != nil {
			return "", err
		}
		// Missing twice at one address: gone, and not moved by another admin between the two steps.
		if kept == missing {
			break
		}
		restored, err := s.copier.CopyFile(kept, files.KindSticker, stickerID[:2])
		if err == nil || !errors.Is(err, os.ErrNotExist) {
			return restored, err
		}
		missing = kept
	}
	return "", pkg.WithCode(fmt.Errorf("%w: the picture of this sticker is gone", pkg.ErrConflict), pkg.CodeStickerFileGone)
}

func (s *stickerModerationService) Purge(ctx context.Context, stickerID, adminID string) error {
	url, err := s.repo.Purge(ctx, stickerID)
	if err != nil {
		return fmt.Errorf("delete sticker %s for good: %w", stickerID, err)
	}
	s.deleteFile(url)
	s.log(adminID, "removed sticker deleted for good", map[string]string{"sticker_id": stickerID})
	return nil
}

func (s *stickerModerationService) deleteFile(url string) {
	if url != "" {
		s.cleanup.Execute(&CleanupPlan{urls: []string{url}})
	}
}

func (s *stickerModerationService) log(adminID, message string, about map[string]string) {
	s.appLog.Log(models.LogLevelInfo, models.LogCategoryGeneral, &adminID, nil, message, about)
}
