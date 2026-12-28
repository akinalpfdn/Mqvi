// Package imageinfo reads what a PNG, GIF or WebP file is from its own structure: type, size in pixels, frames and
// running time. It decodes no pixels. The input is hostile: every length is checked against the bytes that are there, and
// a file whose parts disagree with each other is refused.
package imageinfo

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"time"
)

// ErrInvalid is every refusal: not one of the three formats, truncated, or inconsistent.
var ErrInvalid = errors.New("invalid image")

// Info describes an image. Width and Height bound every frame, not only the canvas.
type Info struct {
	MIME     string
	Ext      string
	Width    int
	Height   int
	Frames   int
	Duration time.Duration
}

// Animated reports whether the image moves.
func (i Info) Animated() bool { return i.Frames > 1 }

// Inspect reads an image.
func Inspect(data []byte) (Info, error) {
	switch {
	case bytes.HasPrefix(data, []byte(pngSignature)):
		return inspectPNG(data)
	case bytes.HasPrefix(data, []byte("GIF87a")), bytes.HasPrefix(data, []byte("GIF89a")):
		return inspectGIF(data)
	case len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		return inspectWebP(data)
	}
	return Info{}, invalid("not a PNG, GIF or WebP file")
}

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrInvalid}, args...)...)
}

// frameDelay is how long browsers show a frame: they play a delay of 10 ms or less as 100 ms.
func frameDelay(d time.Duration) time.Duration {
	if d <= 10*time.Millisecond {
		return 100 * time.Millisecond
	}
	return d
}

const pngSignature = "\x89PNG\r\n\x1a\n"

func inspectPNG(data []byte) (Info, error) {
	info := Info{MIME: "image/png", Ext: ".png", Frames: 1}
	var hasData, ended, animated bool
	var declared, frames uint32
	for pos := len(pngSignature); !ended; {
		if len(data)-pos < 12 {
			return Info{}, invalid("truncated PNG chunk")
		}
		size, kind := binary.BigEndian.Uint32(data[pos:]), string(data[pos+4:pos+8])
		if uint64(size) > uint64(len(data)-pos-12) {
			return Info{}, invalid("PNG chunk %q runs past the file", kind)
		}
		body := data[pos+8 : pos+8+int(size)]
		if (pos == len(pngSignature)) != (kind == "IHDR") {
			return Info{}, invalid("PNG header missing or repeated")
		}
		switch kind {
		case "IHDR":
			if len(body) != 13 {
				return Info{}, invalid("PNG header size")
			}
			w, h := binary.BigEndian.Uint32(body), binary.BigEndian.Uint32(body[4:])
			if w == 0 || h == 0 || w > 1<<30 || h > 1<<30 {
				return Info{}, invalid("PNG dimensions")
			}
			info.Width, info.Height = int(w), int(h)
		case "acTL":
			if len(body) != 8 || animated || hasData {
				return Info{}, invalid("PNG animation header")
			}
			animated, declared = true, binary.BigEndian.Uint32(body)
		case "fcTL":
			if len(body) != 26 {
				return Info{}, invalid("PNG frame header")
			}
			w, h := uint64(binary.BigEndian.Uint32(body[4:])), uint64(binary.BigEndian.Uint32(body[8:]))
			x, y := uint64(binary.BigEndian.Uint32(body[12:])), uint64(binary.BigEndian.Uint32(body[16:]))
			if w == 0 || h == 0 || x+w > uint64(info.Width) || y+h > uint64(info.Height) {
				return Info{}, invalid("PNG frame outside the picture")
			}
			num, den := time.Duration(binary.BigEndian.Uint16(body[20:])), time.Duration(binary.BigEndian.Uint16(body[22:]))
			if den == 0 {
				den = 100
			}
			info.Duration += frameDelay(num * time.Second / den)
			frames++
		case "IDAT":
			hasData = true
		case "IEND":
			ended = true
		}
		pos += 12 + int(size)
	}
	if !hasData {
		return Info{}, invalid("PNG without picture data")
	}
	if !animated {
		// Frame headers without the animation header are ignored by viewers.
		info.Duration = 0
		return info, nil
	}
	if frames == 0 || frames != declared {
		return Info{}, invalid("PNG frame count")
	}
	info.Frames = int(frames)
	return info, nil
}

func inspectGIF(data []byte) (Info, error) {
	info := Info{MIME: "image/gif", Ext: ".gif"}
	if len(data) < 13 {
		return Info{}, invalid("truncated GIF header")
	}
	info.Width, info.Height = int(binary.LittleEndian.Uint16(data[6:])), int(binary.LittleEndian.Uint16(data[8:]))
	pos := 13 + gifColorTable(data[10])
	var delay time.Duration
	for {
		if pos >= len(data) {
			// Files without the end mark are common and shown by every viewer.
			break
		}
		kind := data[pos]
		pos++
		if kind == 0x3B {
			break
		}
		switch kind {
		case 0x21: // extension
			if pos >= len(data) {
				return Info{}, invalid("truncated GIF extension")
			}
			label := data[pos]
			pos++
			if label == 0xF9 && len(data)-pos >= 5 && data[pos] == 4 {
				delay = time.Duration(binary.LittleEndian.Uint16(data[pos+2:])) * 10 * time.Millisecond
			}
		case 0x2C: // frame
			if len(data)-pos < 9 {
				return Info{}, invalid("truncated GIF frame")
			}
			x, y := int(binary.LittleEndian.Uint16(data[pos:])), int(binary.LittleEndian.Uint16(data[pos+2:]))
			w, h := int(binary.LittleEndian.Uint16(data[pos+4:])), int(binary.LittleEndian.Uint16(data[pos+6:]))
			if w == 0 || h == 0 {
				return Info{}, invalid("empty GIF frame")
			}
			// Viewers grow the canvas to a frame that does not fit it.
			info.Width, info.Height = max(info.Width, x+w), max(info.Height, y+h)
			pos += 9 + gifColorTable(data[pos+8]) + 1 // the color table, then the LZW code size
			info.Frames++
			info.Duration += frameDelay(delay)
			delay = 0
		default:
			return Info{}, invalid("unknown GIF block 0x%02x", kind)
		}
		var err error
		if pos, err = skipGIFBlocks(data, pos); err != nil {
			return Info{}, err
		}
	}
	if info.Frames == 0 {
		return Info{}, invalid("GIF without a frame")
	}
	if info.Frames == 1 {
		info.Duration = 0
	}
	return info, nil
}

// gifColorTable is the size of the color table that a packed field announces.
func gifColorTable(packed byte) int {
	if packed&0x80 == 0 {
		return 0
	}
	return 3 << (packed&0x07 + 1)
}

// skipGIFBlocks passes a chain of data blocks and its closing empty one.
func skipGIFBlocks(data []byte, pos int) (int, error) {
	for {
		if pos >= len(data) {
			return 0, invalid("truncated GIF data")
		}
		size := int(data[pos])
		pos += 1 + size
		if size == 0 {
			return pos, nil
		}
	}
}

func inspectWebP(data []byte) (Info, error) {
	info := Info{MIME: "image/webp", Ext: ".webp"}
	size := uint64(binary.LittleEndian.Uint32(data[4:]))
	if size < 4 || size+8 > uint64(len(data)) {
		return Info{}, invalid("WebP size runs past the file")
	}
	var extended, moving bool
	first := true
	err := webpChunks(data[12:size+8], func(kind string, body []byte) error {
		defer func() { first = false }()
		switch kind {
		case "VP8X":
			if !first || len(body) < 10 {
				return invalid("WebP extended header")
			}
			extended, moving = true, body[0]&0x02 != 0
			info.Width, info.Height = 1+uint24(body[4:]), 1+uint24(body[7:])
		case "VP8 ", "VP8L":
			w, h, err := webpBitstream(kind, body)
			if err != nil {
				return err
			}
			if moving || info.Frames != 0 || (extended && (w != info.Width || h != info.Height)) || (!extended && !first) {
				return invalid("WebP picture does not match its header")
			}
			info.Width, info.Height, info.Frames = w, h, 1
		case "ANMF":
			if !moving {
				return invalid("WebP frame outside an animation")
			}
			delay, err := webpFrame(body, info.Width, info.Height)
			if err != nil {
				return err
			}
			info.Frames++
			info.Duration += frameDelay(delay)
		}
		return nil
	})
	if err != nil {
		return Info{}, err
	}
	if info.Frames == 0 {
		return Info{}, invalid("WebP without a picture")
	}
	if info.Frames == 1 {
		info.Duration = 0
	}
	return info, nil
}

// webpChunks walks a run of RIFF chunks that must fill data exactly.
func webpChunks(data []byte, visit func(kind string, body []byte) error) error {
	for len(data) > 0 {
		if len(data) < 8 {
			return invalid("truncated WebP chunk")
		}
		size := uint64(binary.LittleEndian.Uint32(data[4:]))
		if size > uint64(len(data)-8) {
			return invalid("WebP chunk %q runs past its container", data[:4])
		}
		if err := visit(string(data[:4]), data[8:8+size]); err != nil {
			return err
		}
		// Chunks are padded to an even size; some writers leave the last pad byte out.
		data = data[min(8+size+size%2, uint64(len(data))):]
	}
	return nil
}

// webpFrame checks one animation frame: inside the canvas, and its own picture as large as it says.
func webpFrame(body []byte, canvasW, canvasH int) (time.Duration, error) {
	if len(body) < 16 {
		return 0, invalid("truncated WebP frame")
	}
	x, y := 2*uint24(body), 2*uint24(body[3:])
	w, h := 1+uint24(body[6:]), 1+uint24(body[9:])
	if x+w > canvasW || y+h > canvasH {
		return 0, invalid("WebP frame outside the picture")
	}
	pictures := 0
	err := webpChunks(body[16:], func(kind string, data []byte) error {
		if kind != "VP8 " && kind != "VP8L" {
			return nil
		}
		pictures++
		pw, ph, err := webpBitstream(kind, data)
		if err != nil {
			return err
		}
		if pw != w || ph != h {
			return invalid("WebP frame does not match its header")
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	if pictures != 1 {
		return 0, invalid("WebP frame without one picture")
	}
	return time.Duration(uint24(body[12:])) * time.Millisecond, nil
}

// webpBitstream reads the size a lossy or lossless picture carries itself.
func webpBitstream(kind string, body []byte) (int, int, error) {
	if kind == "VP8L" {
		if len(body) < 5 || body[0] != 0x2F {
			return 0, 0, invalid("WebP lossless header")
		}
		bits := binary.LittleEndian.Uint32(body[1:])
		return int(bits&0x3FFF) + 1, int(bits>>14&0x3FFF) + 1, nil
	}
	if len(body) < 10 || body[0]&1 != 0 || body[3] != 0x9D || body[4] != 0x01 || body[5] != 0x2A {
		return 0, 0, invalid("WebP lossy header")
	}
	w, h := int(binary.LittleEndian.Uint16(body[6:])&0x3FFF), int(binary.LittleEndian.Uint16(body[8:])&0x3FFF)
	if w == 0 || h == 0 {
		return 0, 0, invalid("WebP dimensions")
	}
	return w, h, nil
}

func uint24(b []byte) int { return int(b[0]) | int(b[1])<<8 | int(b[2])<<16 }
