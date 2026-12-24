package models

// StoredBytes is what a file and its preview take on disk and are charged to their sender's quota. Both are optional: a
// row can exist before its size is known, and a file may have no preview.
func StoredBytes(fileSize, thumbSize *int64) int64 {
	var total int64
	if fileSize != nil {
		total += *fileSize
	}
	if thumbSize != nil {
		total += *thumbSize
	}
	return total
}
