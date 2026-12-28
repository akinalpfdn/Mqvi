package imageinfo

import (
	"bytes"
	"encoding/binary"
	"errors"
	"math/rand/v2"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func load(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

var samples = []struct {
	file     string
	mime     string
	frames   int
	duration time.Duration
}{
	{"still.png", "image/png", 1, 0},
	{"moving.png", "image/png", 3, 600 * time.Millisecond},
	{"still.gif", "image/gif", 1, 0},
	{"moving.gif", "image/gif", 3, 600 * time.Millisecond},
	{"lossy.webp", "image/webp", 1, 0},
	{"lossless.webp", "image/webp", 1, 0},
	{"lossy_alpha.webp", "image/webp", 1, 0},
	{"moving.webp", "image/webp", 3, 600 * time.Millisecond},
}

func TestInspect_ReadsWhatAnEncoderWrote(t *testing.T) {
	for _, s := range samples {
		t.Run(s.file, func(t *testing.T) {
			info, err := Inspect(load(t, s.file))
			if err != nil {
				t.Fatal(err)
			}
			if info.MIME != s.mime || info.Width != 24 || info.Height != 20 || info.Frames != s.frames || info.Duration != s.duration {
				t.Fatalf("got %+v", info)
			}
			if info.Animated() != (s.frames > 1) {
				t.Fatalf("Animated = %v", info.Animated())
			}
		})
	}
}

// patch changes a copy of a sample; find is where the bytes to change start.
func patch(t *testing.T, file, find string, offset int, with ...byte) []byte {
	t.Helper()
	data := bytes.Clone(load(t, file))
	at := bytes.Index(data, []byte(find))
	if at < 0 {
		t.Fatalf("%s has no %q", file, find)
	}
	copy(data[at+offset:], with)
	return data
}

func TestInspect_RefusesFilesThatLie(t *testing.T) {
	tests := map[string][]byte{
		"empty":                               {},
		"html":                                []byte("<html><script>alert(1)</script></html>"),
		"svg":                                 []byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`),
		"a signature only":                    []byte(pngSignature),
		"png chunk past the file":             patch(t, "still.png", "IDAT", -4, 0x7F, 0xFF, 0xFF, 0xFF),
		"png without width":                   patch(t, "still.png", "IHDR", 4, 0, 0, 0, 0),
		"png frame larger than the canvas":    patch(t, "moving.png", "fcTL", 8, 0, 0, 0x40, 0),
		"png frame at an overflowing offset":  patch(t, "moving.png", "fcTL", 16, 0xFF, 0xFF, 0xFF, 0xFF),
		"png frame count that is not there":   patch(t, "moving.png", "acTL", 4, 0, 0, 0, 1),
		"webp chunk past the file":            patch(t, "lossless.webp", "VP8L", 4, 0xFF, 0xFF, 0xFF, 0x7F),
		"webp riff size past the file":        patch(t, "lossless.webp", "RIFF", 4, 0xFF, 0xFF, 0xFF, 0x7F),
		"webp canvas unlike its picture":      patch(t, "lossy_alpha.webp", "VP8X", 12, 9, 0, 0),
		"webp frame larger than its canvas":   patch(t, "moving.webp", "ANMF", 14, 0xFF, 0x3F, 0),
		"webp frame in a file that is still":  patch(t, "moving.webp", "VP8X", 8, 0),
		"webp frame unlike the picture in it": webpFrameWithBiggerPicture(t),
	}
	for name, data := range tests {
		t.Run(name, func(t *testing.T) {
			if info, err := Inspect(data); !errors.Is(err, ErrInvalid) {
				t.Fatalf("accepted as %+v, err %v", info, err)
			}
		})
	}
}

// The frame says 24x20 while the picture inside is far larger: what a viewer decodes is the picture.
func webpFrameWithBiggerPicture(t *testing.T) []byte {
	data := load(t, "moving.webp")
	frame := bytes.Index(data, []byte("ANMF"))
	kind := bytes.Index(data[frame:], []byte("VP8L"))
	if kind < 0 {
		kind = bytes.Index(data[frame:], []byte("VP8 "))
		out := bytes.Clone(data)
		binary.LittleEndian.PutUint16(out[frame+kind+8+6:], 0x3FFF)
		return out
	}
	out := bytes.Clone(data)
	binary.LittleEndian.PutUint32(out[frame+kind+8+1:], 0x0FFFFFFF)
	return out
}

func TestInspect_AGIFFrameThatGrowsTheCanvasCounts(t *testing.T) {
	data := bytes.Clone(load(t, "still.gif"))
	info, _ := Inspect(data)
	binary.LittleEndian.PutUint16(data[6:], 1)
	binary.LittleEndian.PutUint16(data[8:], 1)

	grown, err := Inspect(data)

	if err != nil || grown.Width != info.Width || grown.Height != info.Height {
		t.Fatalf("got %+v, %v", grown, err)
	}
}

// Browsers play a delay of 10 ms or less as 100 ms, so many "0 ms" frames run far longer than their sum.
func TestInspect_CountsVeryShortDelaysAsBrowsersPlayThem(t *testing.T) {
	data := bytes.Clone(load(t, "moving.gif"))
	for at := 0; ; {
		next := bytes.Index(data[at:], []byte{0x21, 0xF9, 0x04})
		if next < 0 {
			break
		}
		at += next + 3
		binary.LittleEndian.PutUint16(data[at+1:], 0)
	}

	info, err := Inspect(data)

	if err != nil || info.Duration != 300*time.Millisecond {
		t.Fatalf("got %+v, %v", info, err)
	}
}

// Cut anywhere or with any byte changed, a file is read or refused, never a panic.
func TestInspect_SurvivesDamagedFiles(t *testing.T) {
	rng := rand.New(rand.NewPCG(1, 2))
	for _, s := range samples {
		whole := load(t, s.file)
		for n := range whole {
			if _, err := Inspect(whole[:n]); err != nil && !errors.Is(err, ErrInvalid) {
				t.Fatalf("%s cut at %d: %v", s.file, n, err)
			}
		}
		for range 20000 {
			data := bytes.Clone(whole)
			for range 1 + rng.IntN(4) {
				data[rng.IntN(len(data))] = byte(rng.IntN(256))
			}
			if _, err := Inspect(data); err != nil && !errors.Is(err, ErrInvalid) {
				t.Fatalf("%s: %v", s.file, err)
			}
		}
	}
}
