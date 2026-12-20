package services

import (
	"context"
	"math"
	"mime/multipart"
	"strings"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/files"
)

func (s *GroupChat) groupFileBytes(headers []*multipart.FileHeader) (int64, error) {
	if len(headers) > 10 {
		return 0, pkg.ErrBadRequest
	}
	var total int64
	for _, h := range headers {
		if h == nil || h.Size <= 0 || h.Size > s.maxFile || h.Size > math.MaxInt64-total ||
			len(h.Filename) > 255 || files.ValidateSegment(h.Filename) != nil {
			return 0, pkg.ErrBadRequest
		}
		total += h.Size
	}
	return total, nil
}

// Always return the stored prefix. The caller owns rollback even if the
// final file fails to scan or membership changes while scanning.
func (s *GroupChat) storeGroupFiles(ctx context.Context, id string, headers []*multipart.FileHeader) ([]models.GroupAttachment, error) {
	var saved []models.GroupAttachment
	for _, h := range headers {
		file, err := h.Open()
		if err != nil {
			return saved, err
		}
		stored, err := s.uploads.Store(ctx, files.KindGroupDM, id, file, h, s.maxFile)
		file.Close()
		if err != nil {
			return saved, err
		}
		mime, _, _ := strings.Cut(h.Header.Get("Content-Type"), ";")
		if mime == "" || len(mime) > 128 {
			mime = "application/octet-stream"
		}
		saved = append(saved, models.GroupAttachment{Filename: h.Filename, FileURL: stored.RelativeURL, FileSize: stored.Size, MimeType: mime})
		// Multipart sizes come from the server parser. Never commit a
		// different number of bytes than the reservation covers.
		if stored.Size != h.Size {
			return saved, pkg.ErrBadRequest
		}
	}
	return saved, nil
}
