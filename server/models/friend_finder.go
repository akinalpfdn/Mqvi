package models

// FriendRelation is what somebody found is to the one who asks.
type FriendRelation string

const (
	FriendRelationNone     FriendRelation = "none"
	FriendRelationFriend   FriendRelation = "friend"
	FriendRelationIncoming FriendRelation = "incoming"
	FriendRelationOutgoing FriendRelation = "outgoing"
)

// FoundPerson is one answer to a few typed letters. It carries nothing a stranger may not see.
type FoundPerson struct {
	UserID      string         `json:"user_id"`
	Username    string         `json:"username"`
	DisplayName *string        `json:"display_name"`
	AvatarURL   *string        `json:"avatar_url"`
	Relation    FriendRelation `json:"relation"`
	// RequestID is the open request between the two, to accept or withdraw it.
	RequestID *string `json:"request_id,omitempty"`
}

// FriendSuggestion is somebody the user may know, and why. Of mutual friends only the number is told.
type FriendSuggestion struct {
	UserID        string  `json:"user_id"`
	Username      string  `json:"username"`
	DisplayName   *string `json:"display_name"`
	AvatarURL     *string `json:"avatar_url"`
	MutualFriends int     `json:"mutual_friends"`
	SameGroup     bool    `json:"same_group"`
	SameServer    bool    `json:"same_server"`
}
