package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestPublicPages_ShouldAnswerInTheReadersLanguage(t *testing.T) {
	pages := loadPublicPages(fstest.MapFS{
		"pages/home.en.html":    {Data: []byte(`home en <script src="./assets/a.js">`)},
		"pages/home.tr.html":    {Data: []byte(`home tr <script src="./assets/a.js">`)},
		"pages/privacy.en.html": {Data: []byte(`privacy en`)},
	})

	tests := []struct {
		name, path, accept, want string
	}{
		{"crawler without a language", "/", "", "home en"},
		{"turkish browser", "/", "tr-TR,tr;q=0.9,en;q=0.8", "home tr"},
		{"unsupported language", "/", "de-DE,de;q=0.9", "home en"},
		{"malformed header", "/", ";;q=", "home en"},
		{"turkish address for everyone", "/tr", "en-US", "home tr"},
		{"sign-up link", "/register", "", "home en"},
		{"legal page", "/privacy", "", "privacy en"},
		{"page missing from the build", "/terms", "", ""},
		{"screen of the app", "/channels/1", "", ""},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			req.Header.Set("Accept-Language", tc.accept)
			rec := httptest.NewRecorder()
			if served := pages.serve(rec, req); served != (tc.want != "") {
				t.Fatalf("served = %v, want %v", served, tc.want != "")
			}
			body := rec.Body.String()
			if !strings.HasPrefix(body, tc.want) {
				t.Fatalf("body %q, want %q", body, tc.want)
			}
			if strings.Contains(body, `"./`) {
				t.Fatalf("relative asset path left in %q", body)
			}
		})
	}
}
