package models

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

var emailRegex = regexp.MustCompile(`^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$`)

func EmailRegex() *regexp.Regexp {
	return emailRegex
}

type UserStatus string

const (
	UserStatusOnline  UserStatus = "online"
	UserStatusIdle    UserStatus = "idle"
	UserStatusDND     UserStatus = "dnd"
	UserStatusOffline UserStatus = "offline"
)

// User is an account row. As JSON it is what other people may see (MarshalJSON); the owner gets an OwnUser.
type User struct {
	ID           string     `json:"id"`
	Username     string     `json:"username"`
	DisplayName  *string    `json:"display_name"`
	AvatarURL    *string    `json:"avatar_url"`
	WallpaperURL *string    `json:"wallpaper_url"`
	PasswordHash string     `json:"-"`
	Status       UserStatus `json:"status"`
	PrefStatus   UserStatus `json:"pref_status"`
	CustomStatus *string    `json:"custom_status"`
	Email        *string    `json:"email"`
	Language     string     `json:"language"`
	DMPrivacy    string     `json:"dm_privacy"`
	// ReadReceipts and CanBeSuggested have no place in a User's JSON, not even blank; OwnUser carries them.
	ReadReceipts          bool       `json:"-"`
	CanBeSuggested        bool       `json:"-"`
	IsPlatformAdmin       bool       `json:"is_platform_admin"`
	IsPlatformBanned      bool       `json:"is_platform_banned"`
	HasSeenDownloadPrompt bool       `json:"has_seen_download_prompt"`
	HasSeenWelcome        bool       `json:"has_seen_welcome"`
	GuideHidden           bool       `json:"guide_hidden"`
	PlatformBanReason     string     `json:"-"`
	PlatformBannedBy      string     `json:"-"`
	PlatformBannedAt      *time.Time `json:"-"`
	// Soft-delete state. DeletedAt non-null + IsHardDeleted=0 → recoverable account.
	// IsHardDeleted=1 → anonymized tombstone (username renamed, personal data wiped).
	DeletedAt      *time.Time `json:"deleted_at,omitempty"`
	DeletedByAdmin bool       `json:"-"`
	IsHardDeleted  bool       `json:"is_hard_deleted,omitempty"`
	TokenVersion   int        `json:"-"` // bumped to invalidate every prior JWT
	// Platform-admin badge watermarks. NULL = never visited.
	FeedbackLastSeenAt *time.Time `json:"-"`
	ReportsLastSeenAt  *time.Time `json:"-"`
	CreatedAt          time.Time  `json:"created_at"`
}

// userFields is User without its MarshalJSON.
type userFields User

// MarshalJSON blanks what only the owner may see. Here and not where a User is sent: message authors and DM partners
// come from full rows in some paths. The keys stay, blank as history has always sent them, because clients expect them.
func (u User) MarshalJSON() ([]byte, error) {
	u.WallpaperURL, u.Email = nil, nil
	u.PrefStatus, u.Language, u.DMPrivacy = "", "", ""
	u.IsPlatformAdmin, u.IsPlatformBanned = false, false
	u.HasSeenDownloadPrompt, u.HasSeenWelcome, u.GuideHidden = false, false, false
	return json.Marshal(userFields(u))
}

// OwnUser is an account as its owner sees it, with everything. Send it to nobody else.
type OwnUser struct{ User }

func NewOwnUser(user *User) OwnUser {
	return OwnUser{User: *user}
}

func (u OwnUser) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		userFields
		ReadReceipts   bool `json:"read_receipts"`
		CanBeSuggested bool `json:"can_be_suggested"`
	}{userFields(u.User), u.ReadReceipts, u.CanBeSuggested})
}

type CreateUserRequest struct {
	Username    string `json:"username"`
	Password    string `json:"password"`
	DisplayName string `json:"display_name"`
	Email       string `json:"email"`
	InviteCode  string `json:"invite_code"`
	// The language the client is already showing. Persisted so the account agrees with the
	// UI from the first screen — and so push notifications arrive in the same language.
	Language string `json:"language"`
}

func (r *CreateUserRequest) Validate() error {
	r.Username = strings.TrimSpace(r.Username)
	usernameLen := utf8.RuneCountInString(r.Username)
	if usernameLen < 3 || usernameLen > 32 {
		return fmt.Errorf("username must be between 3 and 32 characters")
	}

	for _, ch := range r.Username {
		if !isValidUsernameChar(ch) {
			return fmt.Errorf("username can only contain letters, numbers, and underscores")
		}
	}

	// The password is not checked here. The auth service owns the whole policy — length,
	// identity reuse, breach corpus — and returns a coded error the client can translate.
	// A length check here would shadow that code with a bare English string.
	if r.Password == "" {
		return fmt.Errorf("password is required")
	}

	r.DisplayName = strings.TrimSpace(r.DisplayName)
	if utf8.RuneCountInString(r.DisplayName) > 32 {
		return fmt.Errorf("display name must be at most 32 characters")
	}

	r.Email = strings.TrimSpace(r.Email)
	if r.Email != "" && !emailRegex.MatchString(r.Email) {
		return fmt.Errorf("invalid email format")
	}

	// An unknown or absent language is not an error — older clients send none. Fall back
	// rather than reject, and never store the empty string: it reads as "never chosen".
	if !allowedLanguages[r.Language] {
		r.Language = DefaultUserLanguage
	}

	return nil
}

type LoginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (r *LoginRequest) Validate() error {
	r.Username = strings.TrimSpace(r.Username)
	if r.Username == "" {
		return fmt.Errorf("username is required")
	}
	if r.Password == "" {
		return fmt.Errorf("password is required")
	}
	return nil
}

type UpdateUserRequest struct {
	DisplayName  *string `json:"display_name"`
	CustomStatus *string `json:"custom_status"`
	Language     *string `json:"language"`
}

// ChangeEmailRequest requires current password for security.
type ChangeEmailRequest struct {
	Password string `json:"password"`
	NewEmail string `json:"new_email"` // empty string = remove email
}

func (r *ChangeEmailRequest) Validate() error {
	if r.Password == "" {
		return fmt.Errorf("password is required")
	}
	r.NewEmail = strings.TrimSpace(r.NewEmail)
	if r.NewEmail != "" && !emailRegex.MatchString(r.NewEmail) {
		return fmt.Errorf("invalid email format")
	}
	return nil
}

func isValidUsernameChar(ch rune) bool {
	return (ch >= 'a' && ch <= 'z') ||
		(ch >= 'A' && ch <= 'Z') ||
		(ch >= '0' && ch <= '9') ||
		ch == '_'
}
