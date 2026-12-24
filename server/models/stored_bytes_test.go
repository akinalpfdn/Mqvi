package models

import "testing"

func TestStoredBytes(t *testing.T) {
	size := func(n int64) *int64 { return &n }
	tests := []struct {
		name        string
		file, thumb *int64
		want        int64
	}{
		{"should add the preview to the file", size(100), size(7), 107},
		{"should count the file alone when there is no preview", size(100), nil, 100},
		{"should count the preview alone when the file size is unknown", nil, size(7), 7},
		{"should be zero when nothing is known", nil, nil, 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := StoredBytes(tt.file, tt.thumb); got != tt.want {
				t.Fatalf("got %d, want %d", got, tt.want)
			}
		})
	}
}
