package models

import (
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

const GroupDMMaxMembers = 32

// GroupDM is a roster snapshot. OwnerID is the sole source of ownership.
type GroupDM struct {
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	Description string          `json:"description"`
	AvatarURL   *string         `json:"avatar_url"`
	OwnerID     string          `json:"owner_id"`
	Revision    int64           `json:"revision"`
	CreatedAt   time.Time       `json:"created_at"`
	Members     []GroupDMMember `json:"members"`
}

// GroupProfile omits presence and private account fields.
type GroupProfile struct {
	Username    string     `json:"username"`
	DisplayName *string    `json:"display_name"`
	AvatarURL   *string    `json:"avatar_url"`
	DeletedAt   *time.Time `json:"deleted_at,omitempty"`
}

// A new membership ID is issued on every rejoin. JoinedAt is not a history cutoff.
type GroupDMMember struct {
	GroupProfile
	ID       string    `json:"id"`
	UserID   string    `json:"user_id"`
	IsAdmin  bool      `json:"is_admin"`
	JoinedAt time.Time `json:"joined_at"`
}

func (g *GroupDM) Member(userID string) (GroupDMMember, bool) {
	for _, m := range g.Members {
		if m.UserID == userID {
			return m, true
		}
	}
	return GroupDMMember{}, false
}

type CreateGroupDMRequest struct {
	Name        string   `json:"name"`
	ClientNonce string   `json:"client_nonce"`
	FriendIDs   []string `json:"friend_ids"`
}

func (r CreateGroupDMRequest) Validate() error {
	if r.ClientNonce == "" || validateClientNonce(r.ClientNonce) != nil {
		return fmt.Errorf("invalid group creation nonce")
	}
	name := strings.TrimSpace(r.Name)
	if name == "" || !utf8.ValidString(name) || strings.ContainsRune(name, 0) || utf8.RuneCountInString(name) > 100 {
		return fmt.Errorf("group name must be between 1 and 100 characters")
	}
	if len(r.FriendIDs) < 2 || len(r.FriendIDs) >= GroupDMMaxMembers {
		return fmt.Errorf("a group must start with 3 to %d members", GroupDMMaxMembers)
	}
	return nil
}

// GroupDMVersion binds a mutation to the caller's current membership and roster.
type GroupDMVersion struct {
	GroupID      string `json:"-"`
	MembershipID string `json:"membership_id"`
	Revision     int64  `json:"revision"`
}

// The index exposes only the group name and sender to a returning invitee.
// Membership details and history are available only after acceptance.
type GroupDMIndexItem struct {
	AvatarURL    *string       `json:"avatar_url,omitempty"`
	CreatedAt    *time.Time    `json:"created_at,omitempty"`
	ID           string        `json:"id"`
	Name         string        `json:"name"`
	MembershipID string        `json:"membership_id,omitempty"`
	Revision     int64         `json:"revision,omitempty"`
	InvitationID string        `json:"invitation_id,omitempty"`
	InvitedBy    string        `json:"invited_by,omitempty"`
	LastMessage  *GroupPreview `json:"last_message,omitempty"`
	Unread       int64         `json:"unread,omitempty"`
	Muted        bool          `json:"muted,omitempty"`
}

type GroupDMPage struct {
	Items []GroupDMIndexItem `json:"items"`
	Next  string             `json:"next,omitempty"`
}
