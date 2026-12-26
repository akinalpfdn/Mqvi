package handlers

import (
	"bytes"
	"context"
	"errors"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"path/filepath"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
)

// picturePipeline stores a picture, and the client hangs up right after.
type picturePipeline struct {
	services.UploadPipeline
	url    string
	hangUp context.CancelFunc
}

func (p picturePipeline) Store(context.Context, files.Kind, string, multipart.File, *multipart.FileHeader, int64) (*services.StoredUpload, error) {
	p.hangUp()
	return &services.StoredUpload{RelativeURL: p.url}, nil
}

type plainURLs struct{}

func (plainURLs) SignURL(u string) string      { return u }
func (plainURLs) SignURLPtr(u *string) *string { return u }

// pictureStore answers every save of a picture with err, after checking that a client who hung up cannot cut it.
type pictureStore struct {
	err error
	old *string
}

type pictureMembers struct {
	services.MemberService
	pictureStore
}

type pictureServers struct {
	services.ServerService
	pictureStore
}

type pictureUsers struct {
	repository.UserRepository
	pictureStore
}

func (s pictureStore) save(ctx context.Context) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return s.err
}
func (s pictureMembers) UpdateProfile(ctx context.Context, _ string, _ *models.UpdateProfileRequest) (*models.MemberWithRoles, error) {
	return &models.MemberWithRoles{}, s.save(ctx)
}
func (s pictureServers) GetServerRaw(context.Context, string) (*models.Server, error) {
	return &models.Server{IconURL: s.old, BannerURL: s.old}, nil
}
func (s pictureServers) UpdateIcon(ctx context.Context, _, _ string) (*models.Server, error) {
	return &models.Server{}, s.save(ctx)
}
func (s pictureServers) UpdateBanner(ctx context.Context, _, _ string) (*models.Server, error) {
	return &models.Server{}, s.save(ctx)
}

func (s pictureUsers) UpdateWallpaper(ctx context.Context, _ string, _ *string) error {
	return s.save(ctx)
}

func pictureRequest(t *testing.T, user *models.User) *http.Request {
	t.Helper()
	body := &bytes.Buffer{}
	form := multipart.NewWriter(body)
	part, err := form.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="file"; filename="a.png"`}, "Content-Type": {"image/png"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write([]byte("png")); err != nil {
		t.Fatal(err)
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/", body)
	req.Header.Set("Content-Type", form.FormDataContentType())
	ctx := context.WithValue(req.Context(), ctxkeys.User, user)
	return req.WithContext(context.WithValue(ctx, ctxkeys.ServerID, "srv"))
}

// The picture in use must never lose its file: the old one goes only after the new one is saved, and the new one goes
// when it could not be.
func TestPictureChange_ShouldDeleteOnlyTheFileThatIsNoLongerUsed(t *testing.T) {
	routes := map[string]struct {
		call    func(*AvatarHandler, http.ResponseWriter, *http.Request)
		removes bool
	}{
		"avatar":           {(*AvatarHandler).UploadUserAvatar, false},
		"wallpaper":        {(*AvatarHandler).UploadUserWallpaper, false},
		"icon":             {(*AvatarHandler).UploadServerIcon, false},
		"banner":           {(*AvatarHandler).UploadServerBanner, false},
		"wallpaper delete": {(*AvatarHandler).DeleteUserWallpaper, true},
	}
	for name, route := range routes {
		for outcome, err := range map[string]error{"saved": nil, "failed": errors.New("disk full")} {
			t.Run(name+" "+outcome, func(t *testing.T) {
				dir := t.TempDir()
				locator := files.NewLocator(dir, "")
				put := func(file string) (string, string) {
					path := filepath.Join(dir, "avatars", "u1", file)
					if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(path, []byte("png"), 0o644); err != nil {
						t.Fatal(err)
					}
					return "/api/files/avatars/u1/" + file, path
				}
				oldURL, oldPath := put("old.png")
				newURL, newPath := put("new.png")
				store := pictureStore{err: err, old: &oldURL}
				req := pictureRequest(t, &models.User{ID: "u1", AvatarURL: &oldURL, WallpaperURL: &oldURL})
				ctx, hangUp := context.WithCancel(req.Context())
				defer hangUp()
				h := NewAvatarHandler(pictureUsers{pictureStore: store}, pictureMembers{pictureStore: store}, pictureServers{pictureStore: store},
					locator, picturePipeline{url: newURL, hangUp: hangUp}, plainURLs{})
				rec := httptest.NewRecorder()

				route.call(h, rec, req.WithContext(ctx))

				exists := func(path string) bool { _, err := os.Stat(path); return err == nil }
				if (rec.Code < 300) != (err == nil) {
					t.Fatalf("status %d", rec.Code)
				}
				if exists(oldPath) != (err != nil) {
					t.Fatalf("old file kept: %v", exists(oldPath))
				}
				if !route.removes && exists(newPath) != (err == nil) {
					t.Fatalf("new file kept: %v", exists(newPath))
				}
			})
		}
	}
}
