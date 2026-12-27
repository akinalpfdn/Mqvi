package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func TestServeFrontendFile_ShouldCacheOnlyTheVersionedRuntimeForGood(t *testing.T) {
	frontend := fstest.MapFS{
		"index.html": {Data: []byte("<html></html>")},
		"camera-effects/0.10.14/vision_wasm_internal.wasm": {Data: []byte("wasm")},
	}
	const immutable = "public, max-age=31536000, immutable"
	tests := []struct {
		path, cache, contentType string
		served                   bool
	}{
		{"/camera-effects/0.10.14/vision_wasm_internal.wasm", immutable, "application/wasm", true},
		{"/", "", "text/html; charset=utf-8", true},
		// Marked immutable, a missing file would keep the app's page in its place for a year.
		{"/camera-effects/0.0.0/vision_wasm_internal.wasm", "", "", false},
	}
	for _, tc := range tests {
		t.Run(tc.path, func(t *testing.T) {
			rec := httptest.NewRecorder()
			served := serveFrontendFile(rec, httptest.NewRequest(http.MethodGet, tc.path, nil), frontend)
			if served != tc.served {
				t.Fatalf("served = %v, want %v", served, tc.served)
			}
			if got := rec.Header().Get("Cache-Control"); got != tc.cache {
				t.Errorf("Cache-Control = %q, want %q", got, tc.cache)
			}
			if got := rec.Header().Get("Content-Type"); got != tc.contentType {
				t.Errorf("Content-Type = %q, want %q", got, tc.contentType)
			}
		})
	}
}
