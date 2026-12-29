package files

import (
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

func TestCopyFile_MakesAnotherFileWithTheSameBytes(t *testing.T) {
	l := NewLocator(t.TempDir(), "")
	stored, err := l.SaveFile(KindSticker, "ab", "x.webp", func(f *os.File) error { _, err := f.WriteString("picture"); return err })
	if err != nil {
		t.Fatal(err)
	}
	disk := func(url string) string {
		t.Helper()
		path, err := l.ResolveServePath(strings.TrimPrefix(url, URLPathPrefix+"/"))
		if err != nil {
			t.Fatal(err)
		}
		return path
	}
	// The nightly walk spares only young files, so a copy must not look as old as what it was made from.
	old := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(disk(stored), old, old); err != nil {
		t.Fatal(err)
	}
	first, err := l.CopyFile(stored, KindRemovedSticker, "ab")
	if err != nil {
		t.Fatal(err)
	}
	second, err := l.CopyFile(stored, KindRemovedSticker, "ab")
	if err != nil || first == second || !strings.HasPrefix(first, URLPathPrefix+"/removed-stickers/ab/") || !strings.HasSuffix(first, ".webp") {
		t.Fatalf("copies %q and %q, %v", first, second, err)
	}
	l.DeleteFromURL(stored)
	data, err := os.ReadFile(disk(first))
	if err != nil || string(data) != "picture" {
		t.Fatalf("copy holds %q, %v", data, err)
	}
	if info, err := os.Stat(disk(first)); err != nil || time.Since(info.ModTime()) > time.Hour {
		t.Fatalf("copy is from %v, %v", info.ModTime(), err)
	}
	if _, err := l.CopyFile(stored, KindRemovedSticker, "ab"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a missing file: %v", err)
	}
	if _, err := l.CopyFile(URLPathPrefix+"/stickers/../x", KindRemovedSticker, "ab"); !errors.Is(err, ErrInvalidSegment) {
		t.Fatalf("a path outside: %v", err)
	}
}
