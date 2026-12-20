package services

import (
	"context"
	"mime/multipart"
	"strings"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/files"
)

// Always return the stored prefix. The caller owns rollback even if the
// final file fails to scan or membership changes while scanning.
func (s *GroupChat) storeGroupFiles(ctx context.Context, id string, headers []*multipart.FileHeader) ([]models.GroupAttachment, error) {
	if len(headers) > 10 {
		return nil, pkg.ErrBadRequest
	}
	var saved []models.GroupAttachment
	for _, h := range headers {
		if h == nil || h.Size <= 0 || h.Size > s.maxFile || len(h.Filename) > 255 || files.ValidateSegment(h.Filename) != nil {
			return saved, pkg.ErrBadRequest
		}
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
	}
	return saved, nil
}
