package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/akinalp/mqvi/handlers"
	"github.com/akinalp/mqvi/pkg/fileacl"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

// Taking a sticker from everybody, and giving it back, is for platform admins only.
func TestStickerModerationRoutes(t *testing.T) {
	f := dbtest.New(t)
	for _, id := range []string{"admin", "user"} {
		f.User(id)
	}
	for _, q := range []string{
		`UPDATE users SET is_platform_admin = 1 WHERE id = 'admin'`,
		`INSERT INTO sticker_files (id, sha256, file_url, file_size, mime_type, width, height) VALUES ('sticker1', 'h', '/api/files/stickers/ab/x.png', 1, 'image/png', 20, 20)`,
		`INSERT INTO reports (id, reporter_id, reported_user_id, reason, description, sticker_id) VALUES ('r', 'admin', 'user', 'spam', 'about a sticker', 'sticker1')`,
	} {
		if _, err := f.DB.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	users := repository.NewSQLiteUserRepo(f.DB)
	cleanup := services.NewFileCleanupService(f.DB, &testutil.MockFileDeleter{}, nil, nil, nil)
	locator := files.NewLocator(t.TempDir(), "")
	if _, err := locator.SaveFile(files.KindSticker, "ab", "x.png", func(dst *os.File) error { return nil }); err != nil {
		t.Fatal(err)
	}
	moderation := services.NewStickerModerationService(repository.NewSQLiteStickerModerationRepo(f.DB), locator, cleanup, &testutil.MockBroadcaster{},
		&testutil.MockFileURLSigner{}, services.NewAppLogService(nil))
	mux := http.NewServeMux()
	initRoutes(mux, &Handlers{StickerModeration: handlers.NewStickerModerationHandler(moderation)},
		groupAuthStub{}, users, nil, nil, nil, fileacl.NewChecker(nil, nil, nil, nil, nil, nil, nil))

	for _, step := range []struct {
		method, path string
		want         int
		answer       string
	}{
		{"POST", "/api/admin/stickers/sticker1/restore", 404, ""},
		{"DELETE", "/api/admin/stickers/sticker1", 404, ""},
		{"GET", "/api/admin/reports/r/sticker", 200, `{"kept_by":0,"messages":0}`},
		{"DELETE", "/api/admin/reports/nope/sticker", 404, ""},
		{"DELETE", "/api/admin/reports/r/sticker", 200, ""},
		{"DELETE", "/api/admin/reports/r/sticker", 200, ""},
		{"GET", "/api/admin/stickers/removed", 200, `"report_id":"r"`},
		{"POST", "/api/admin/stickers/sticker1/restore", 200, ""},
		{"GET", "/api/admin/stickers/removed", 200, `{"stickers":[],"total":0}`},
		{"DELETE", "/api/admin/reports/r/sticker", 200, ""},
		{"DELETE", "/api/admin/stickers/sticker1", 200, ""},
		{"GET", "/api/admin/stickers/removed", 200, `{"stickers":[],"total":0}`},
	} {
		for actor, want := range map[string]int{"": 401, "user": 403, "admin": step.want} {
			r := httptest.NewRequest(step.method, step.path, nil)
			if actor != "" {
				r.Header.Set("Authorization", "Bearer "+actor)
			}
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, r)
			if w.Code != want || actor == "admin" && !strings.Contains(w.Body.String(), step.answer) {
				t.Fatalf("%s %s as %q: %d %s, want %d %s", step.method, step.path, actor, w.Code, w.Body.String(), want, step.answer)
			}
		}
	}
	var removedBy, removedFor string
	if err := f.DB.QueryRow(`SELECT removed_by, removed_for FROM sticker_files WHERE id = 'sticker1'`).Scan(&removedBy, &removedFor); err != nil || removedBy != "admin" || removedFor != "r" {
		t.Fatalf("removed by %q for %q, %v", removedBy, removedFor, err)
	}
}
