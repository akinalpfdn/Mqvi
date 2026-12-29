package models

// StickerUsage is what taking a sticker down reaches.
type StickerUsage struct {
	KeptBy   int `json:"kept_by"`
	Messages int `json:"messages"`
}

// StickerRemoval is what an admin's removal did. Done is false when the sticker was down already.
type StickerRemoval struct {
	Done bool
	// FileURL is the picture everybody could open until now.
	FileURL string
	Usage   StickerUsage
	// Changes is what it did to each library that had the sticker.
	Changes map[string]StickerChange
}

// ReportedSticker is the sticker of a report as it is stored now.
type ReportedSticker struct {
	ID      string
	FileURL string
	Removed bool
}

// StickerCopy is what a removal keeps for the admins.
type StickerCopy struct {
	// Of is the address the sticker had when it was copied. The removal counts only while it still has it.
	Of string
	// URL is the copy. Empty with FileGone: the sticker had an address and there was no file.
	URL      string
	FileGone bool
}

// RemovedSticker is a picture an admin took down, for the list where one puts it back or deletes it for good.
type RemovedSticker struct {
	ID        string  `json:"id"`
	FileURL   string  `json:"file_url"`
	Width     int     `json:"width"`
	Height    int     `json:"height"`
	Animated  bool    `json:"animated"`
	RemovedAt string  `json:"removed_at"`
	RemovedBy *string `json:"removed_by_username"`
	// The report it was removed for; nil once that is deleted.
	ReportID         *string       `json:"report_id"`
	Reason           *ReportReason `json:"reason"`
	Description      *string       `json:"description"`
	ReportedUsername *string       `json:"reported_username"`
}
