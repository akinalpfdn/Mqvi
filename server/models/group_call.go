package models

import "time"

// SocketID is the ready session_id. The server resolves its app and login.
type GroupCallCommand struct {
	Action      string      `json:"action"`
	Membership  string      `json:"membership_id"`
	SocketID    string      `json:"socket_id"`
	CallID      string      `json:"call_id"`
	CallType    P2PCallType `json:"call_type"`
	PreviousApp string      `json:"previous_instance_id"`
}

// GroupCallState is a per-viewer snapshot. Only the acting owner receives
// controls. Neither the ring audience nor the device list is public.
type GroupCallState struct {
	ID           string      `json:"call_id,omitempty"`
	Group        string      `json:"group_id,omitempty"`
	Membership   string      `json:"membership_id,omitempty"`
	Caller       string      `json:"caller_id,omitempty"`
	Type         P2PCallType `json:"call_type,omitempty"`
	Participants []string    `json:"participants,omitempty"`
	Active       bool        `json:"active"`
	RingID       string      `json:"ring_id,omitempty"`
	RingUntil    *time.Time  `json:"ring_until,omitempty"`
	RoomID       string      `json:"room_id,omitempty"`
	RejoinKey    string      `json:"rejoin_key,omitempty"`
	EndKey       string      `json:"end_key,omitempty"`
	KeepAliveMs  string      `json:"keep_alive_ms,omitempty"`
	// MoveSeq is P2PCallBroadcast.MoveSeq for a group call.
	MoveSeq int `json:"move_seq,omitempty"`
}
