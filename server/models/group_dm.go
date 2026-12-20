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
	ID, Name, Description string
	AvatarURL             *string
	OwnerID               string
	Revision              int64
	CreatedAt             time.Time
	Members               []GroupDMMember
}

// A new membership ID is issued on every rejoin. JoinedAt is not a history cutoff.
type GroupDMMember struct {
	ID, UserID string
	IsAdmin    bool
	JoinedAt   time.Time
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
	Name        string
	ClientNonce string
	FriendIDs   []string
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
	GroupID, MembershipID string
	Revision              int64
}
