package models

// ChangePosition places one change in its conversation's change log (design 009). Zero on anything that is not itself
// a change, such as a message read back in a page. A repeated send answers with the place of the message it created.
type ChangePosition struct {
	ChangeSeq int64 `json:"change_seq,omitempty"`
	// PrevSeq is the conversation's change before this one: a client that does not hold it missed something. Nil when
	// this is no change; zero for the first change of a conversation.
	PrevSeq *int64 `json:"prev_seq,omitempty"`
}

// ReactionChange is the outcome of toggling a reaction.
type ReactionChange struct {
	ChangePosition
	Added bool
	// Reactions of the message right after the toggle.
	Reactions []ReactionGroup
}

// MessageChanges is what changed in a channel after a sequence (design 009).
type MessageChanges struct {
	// Edited: the messages edited in the stretch, as they are now.
	Edited []Message `json:"edited"`
	// Deleted: the ids of the messages deleted in the stretch.
	Deleted []string `json:"deleted"`
	// Seq: the sequence the stretch reached; the next request asks after it.
	Seq     int64 `json:"seq"`
	HasMore bool  `json:"has_more"`
	// Complete is false when the log cannot tell everything since the sequence asked after: what the client holds is
	// fetched again.
	Complete bool `json:"complete"`
	// Created and PinsChanged are only filled for a client that asked for them.
	Created     *[]Message `json:"created,omitempty"`
	PinsChanged *bool      `json:"pins_changed,omitempty"`
}

// DMMessageChanges is MessageChanges for a DM.
type DMMessageChanges struct {
	Edited      []DMMessage  `json:"edited"`
	Deleted     []string     `json:"deleted"`
	Seq         int64        `json:"seq"`
	HasMore     bool         `json:"has_more"`
	Complete    bool         `json:"complete"`
	Created     *[]DMMessage `json:"created,omitempty"`
	PinsChanged *bool        `json:"pins_changed,omitempty"`
}

// ConversationChange names a conversation and its newest change.
type ConversationChange struct {
	ConversationID string
	ChangeSeq      int64
}

// ChangedConversations are the conversations a bulk change touched.
type ChangedConversations struct {
	Channels []ConversationChange
	DMs      []ConversationChange
}

// UserDeletion is who has to hear of an account deletion once it is committed.
type UserDeletion struct {
	// GroupPeers shared a group DM with the user.
	GroupPeers []string
	// Changed: the conversations that lost the user's reactions or pins.
	Changed ChangedConversations
}
