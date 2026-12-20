package services

import (
	"context"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/repository"
)

type GroupInfoUpdate struct {
	Name, Description string
	Avatar            *multipart.FileHeader
	RemoveAvatar      bool
}

func groupPhotoPath(id string, path *string) string {
	if path == nil {
		return ""
	}
	clean, err := normalizeOwnAvatarURL(*path, "group-"+id)
	if err != nil || clean != *path {
		return ""
	}
	return clean
}

func SignedGroupPhoto(signer FileURLSigner, id string, path *string) *string {
	if groupPhotoPath(id, path) == "" {
		return nil
	}
	return signer.SignURLPtr(path)
}

func (s *GroupDMMembership) storePhoto(ctx context.Context, id string, header *multipart.FileHeader) (string, error) {
	if header.Size <= 0 || header.Size > MaxAvatarBytes {
		return "", pkg.ErrBadRequest
	}
	file, err := header.Open()
	if err != nil {
		return "", err
	}
	defer file.Close()
	var prefix [512]byte
	n, err := io.ReadFull(file, prefix[:])
	if err != nil && err != io.ErrUnexpectedEOF {
		return "", pkg.ErrBadRequest
	}
	// Derive the served extension from the uploaded bytes, never the client filename.
	var ext string
	switch http.DetectContentType(prefix[:n]) {
	case "image/png":
		ext = "png"
	case "image/jpeg":
		ext = "jpg"
	case "image/webp":
		ext = "webp"
	case "image/gif":
		ext = "gif"
	default:
		return "", pkg.ErrBadRequest
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return "", err
	}
	copyHeader := *header
	copyHeader.Filename = "group." + ext
	upload, err := s.uploads.Store(ctx, files.KindAvatar, "group-"+id, file, &copyHeader, MaxAvatarBytes)
	if err != nil {
		return "", err
	}
	return upload.RelativeURL, nil
}

func canEditGroup(g *models.GroupDM, actor string, v models.GroupDMVersion) error {
	me, ok := g.Member(actor)
	if !ok || me.ID != v.MembershipID || g.Revision != v.Revision {
		return pkg.ErrConflict
	}
	if actor != g.OwnerID && !me.IsAdmin {
		return pkg.ErrForbidden
	}
	return nil
}

func (s *GroupDMMembership) UpdateInfo(ctx context.Context, actor string, v models.GroupDMVersion, edit GroupInfoUpdate) error {
	name, description := strings.TrimSpace(edit.Name), strings.TrimSpace(edit.Description)
	if name == "" || utf8.RuneCountInString(name) > 100 || utf8.RuneCountInString(description) > 1000 ||
		strings.ContainsRune(name, 0) || strings.ContainsRune(description, 0) || !utf8.ValidString(name) || !utf8.ValidString(description) ||
		(edit.Avatar != nil && edit.RemoveAvatar) {
		return pkg.ErrBadRequest
	}
	var uploaded, previous string
	if edit.Avatar != nil {
		g, err := s.repo.ForMember(ctx, v.GroupID, actor)
		if err != nil {
			return err
		}
		if err := canEditGroup(g, actor, v); err != nil {
			return err
		}
		uploaded, err = s.storePhoto(ctx, g.ID, edit.Avatar)
		if err != nil {
			return err
		}
	}
	// Recheck after scanning. The old image stays live until the commit.
	err := s.mutate(ctx, actor, v, rosterEffects{rename: true}, func(repo repository.GroupDMWriter, g *models.GroupDM, _ models.GroupDMMember) error {
		if err := canEditGroup(g, actor, v); err != nil {
			return err
		}
		photo := g.AvatarURL
		if edit.RemoveAvatar || uploaded != "" {
			previous = groupPhotoPath(g.ID, photo)
			photo = nil
			if uploaded != "" {
				photo = &uploaded
			}
		}
		return repo.UpdateInfo(ctx, g.ID, name, description, photo)
	})
	if err != nil {
		if uploaded != "" {
			s.uploads.DeleteFromURL(uploaded)
		}
		return err
	}
	if previous != "" {
		s.uploads.DeleteFromURL(previous)
	}
	return nil
}
