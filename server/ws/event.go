package ws

import "github.com/akinalp/mqvi/models"

// Event is the WebSocket message format.
// Seq is a monotonic counter for gap detection on the client side.
type Event struct {
	Op       string `json:"op"`
	Data     any    `json:"d,omitempty"`
	Seq      int64  `json:"seq,omitempty"`
	ServerID string `json:"server_id,omitempty"`
	// Optional hints on group_dm_changed. Older clients still refresh the full thread.
	ReceiptsOnly bool `json:"receipts_only,omitempty"`
	ThreadOnly   bool `json:"thread_only,omitempty"`
	AppendOnly   bool `json:"append_only,omitempty"`
}

// ─── Operation Constants ───

// Client -> Server
const (
	OpHeartbeat      = "heartbeat"
	OpVoiceTyping    = "voice_typing"
	OpTyping         = "typing"
	OpPresenceUpdate = "presence_update"
)

// Server -> Client
const (
	OpReady        = "ready"
	OpHeartbeatAck = "heartbeat_ack"
	// OpServerShutdown is sent to every connection just before a graceful shutdown closes the
	// socket, so the client reconnects deliberately (after a small random delay) instead of
	// discovering the drop on its own backoff. Turns a restart the user would feel into one they
	// do not.
	OpServerShutdown = "server_shutdown"
	// OpSessionRevoked tells a connection its device was signed out from elsewhere (devices
	// screen, password change). The client signs out locally; the socket closes right after.
	OpSessionRevoked = "session_revoked"
	OpMessageCreate  = "message_create"
	OpMessageUpdate  = "message_update"
	OpMessageDelete  = "message_delete"
	OpChannelCreate  = "channel_create"
	OpChannelUpdate  = "channel_update"
	OpChannelDelete  = "channel_delete"
	OpCategoryCreate = "category_create"
	OpCategoryUpdate = "category_update"
	OpCategoryDelete = "category_delete"
	OpTypingStart    = "typing_start"
	OpPresence       = "presence_update"
	OpMemberJoin     = "member_join"
	OpMemberLeave    = "member_leave"
	OpMemberUpdate   = "member_update"
	OpRoleCreate     = "role_create"
	OpRoleUpdate     = "role_update"
	OpRoleDelete     = "role_delete"
	OpRolesReorder   = "roles_reorder"
	OpServerUpdate   = "server_update"
	OpServerCreate   = "server_create"
	OpServerDelete   = "server_delete"
	OpServerRestore  = "server_restore"

	// OpJoinRequestUpdate signals that a server's pending join-request count changed.
	// Broadcast to all server members; only PermApproveMembers holders render it.
	OpJoinRequestUpdate = "join_request_update"

	OpMessagePin   = "message_pin"
	OpMessageUnpin = "message_unpin"

	OpReactionUpdate = "reaction_update"

	OpChannelPermissionUpdate = "channel_permission_update"
	OpChannelPermissionDelete = "channel_permission_delete"

	OpChannelReorder  = "channel_reorder"
	OpCategoryReorder = "category_reorder"

	OpGroupCallChanged = "group_call_changed"
	OpGroupDMSync      = "group_dm_sync"
	OpGroupDMChanged   = "group_dm_changed"

	// DM operations
	OpDMChannelCreate  = "dm_channel_create"
	OpDMMessageCreate  = "dm_message_create"
	OpDMMessageUpdate  = "dm_message_update"
	OpDMMessageDelete  = "dm_message_delete"
	OpDMReactionUpdate = "dm_reaction_update"
	OpDMTypingStart    = "dm_typing_start"
	OpDMMessagePin     = "dm_message_pin"
	OpDMMessageUnpin   = "dm_message_unpin"
	OpDMRead           = "dm_read"
	// OpDMDelivered tells a DM's sender how far the other participant has received it.
	OpDMDelivered = "dm_delivered"
	// OpDMReadReceipt tells a DM's sender how far the other participant has read it. OpDMRead is the reader's own.
	OpDMReadReceipt         = "dm_read_receipt"
	OpDMSettingsUpdate      = "dm_settings_update"
	OpDMRequestAccept       = "dm_request_accept"
	OpDMRequestDecline      = "dm_request_decline"
	OpDMChannelStatusChange = "dm_channel_status_change"

	// OpConversationChanged says that messages of a channel or DM changed in bulk, without saying how: a client that
	// shows it asks for the changes.
	OpConversationChanged = "conversation_changed"

	// Block operations
	OpUserBlock   = "user_block"
	OpUserUnblock = "user_unblock"

	// Voice operations
	OpVoiceStateUpdate        = "voice_state_update"
	OpVoiceStatesSync         = "voice_states_sync"
	OpVoiceServerStatesSync   = "voice_server_states_sync"  // replaces one server's voice states (visibility changed)
	OpVoiceChannelTimerStart  = "voice_channel_timer_start" // first user joined → call started
	OpVoiceChannelTimerStop   = "voice_channel_timer_stop"  // last user left → call ended
	OpVoiceMessageCreate      = "voice_message_create"      // ephemeral voice chat message sent
	OpVoiceReactionUpdate     = "voice_reaction_update"
	OpVoiceMessageUpdate      = "voice_message_update" // ephemeral voice chat message edited
	OpVoiceMessageDelete      = "voice_message_delete" // ephemeral voice chat message deleted
	OpScreenShareViewerUpdate = "screen_share_viewer_update"

	// Friend operations
	OpFriendRequestCreate  = "friend_request_create"
	OpFriendRequestAccept  = "friend_request_accept"
	OpFriendRequestDecline = "friend_request_decline"
	OpFriendRemove         = "friend_remove"
	// OpFriendsChanged tells a user's own devices that they did something about a friend or a request on one of them.
	OpFriendsChanged = "friends_changed"
	// OpFriendSuggestionDismissed tells a user's own devices whom they crossed out.
	OpFriendSuggestionDismissed = "friend_suggestion_dismissed"
)

// Client -> Server voice operations
const (
	OpVoiceJoin             = "voice_join"
	OpVoiceLeave            = "voice_leave"
	OpVoiceStateUpdateReq   = "voice_state_update_request"
	OpVoiceAdminStateUpdate = "voice_admin_state_update"
	OpVoiceMoveUser         = "voice_move_user"
	OpVoiceDisconnectUser   = "voice_disconnect_user"
	OpScreenShareWatch      = "screen_share_watch"
	OpVoiceActivity         = "voice_activity" // client reports mouse/keyboard/VAD/screen share activity
)

// Server -> Client voice moderation
const (
	OpVoiceForceMove       = "voice_force_move"
	OpVoiceForceDisconnect = "voice_force_disconnect"
	OpVoiceAFKKick         = "voice_afk_kick" // user kicked for inactivity
	// OpVoiceReplaced tells an app that the call it held now belongs to another app of the user,
	// or that a call it re-asserts is not its own. Sent to that app's connections only.
	OpVoiceReplaced = "voice_replaced"
	// OpVoiceJoined tells the app that sent a voice_join that the server applied it.
	OpVoiceJoined = "voice_joined"
)

// Direct call lifecycle. The existing wire names are stable across media transports.
// 1. Caller: p2p_call_initiate -> Server validate -> Receiver: p2p_call_initiate
// 2. Receiver: p2p_call_accept -> Server update -> Caller: p2p_call_accept
// 3. Both owners request a LiveKit room grant via HTTP.
// 4. Either: p2p_call_end -> Server cleanup -> Other: p2p_call_end
const (
	OpP2PCallInitiate = "p2p_call_initiate"
	OpP2PCallAccept   = "p2p_call_accept"
	OpP2PCallDecline  = "p2p_call_decline"
	OpP2PCallEnd      = "p2p_call_end"
	OpP2PCallBusy     = "p2p_call_busy"
	// OpP2PCallResume rebinds call control when the LiveKit room survives a socket loss.
	OpP2PCallResume = "p2p_call_resume"
	// OpP2PCallAdopt — a reloaded iOS page takes over the call the page before it ran, whose
	// native media never stopped; OpP2PCallAdopted hands it the call when it may.
	OpP2PCallAdopt   = "p2p_call_adopt"
	OpP2PCallAdopted = "p2p_call_adopted"
	// OpP2PCallError — sent to the connection that dialled when no call started, with the reason.
	OpP2PCallError = "p2p_call_error"
	// OpCallMoved tells the app that held a call, 1:1 or group, that another device of its user took it
	// over (CallMovedData). It lets go without hanging up.
	OpCallMoved = "call_moved"
)

// OpStickersChanged tells every device of a user that their sticker packs went from one revision to another. One that has
// another revision than To asks for what changed since its own.
const OpStickersChanged = "stickers_changed"

type StickersChangedData struct {
	From int64 `json:"from"`
	To   int64 `json:"to"`
}

// OpStickerRemoved tells everybody that an admin took a sticker down: its picture goes from open chats at once.
const OpStickerRemoved = "sticker_removed"

// OpStickerRestored tells everybody that it was put back. Its picture has a new address, which only the messages tell.
const OpStickerRestored = "sticker_restored"

// StickerModeratedData names the sticker and nothing else: not everybody may see it.
type StickerModeratedData struct {
	StickerID string `json:"sticker_id"`
}

// OpP2PCallRung tells the receiver's apps which devices CallKit is ringing (P2PCallRungData).
const OpP2PCallRung = "p2p_call_rung"

// OpVoiceMoveFallback tells the app holding a moved call that its native engine was not found in the
// move's target in time: the page moves the call itself (VoiceMoveFallbackData).
const OpVoiceMoveFallback = "voice_move_fallback"

// OpVoiceModerationUpdate tells a server's members that a member's server mute or deafen changed.
const OpVoiceModerationUpdate = "voice_moderation_update"

// P2PCallErrorData.Reason values. A client that does not know one shows the generic failure.
const (
	P2PCallRefusedDisabled    = "calls_unavailable"
	P2PCallRefusedNotFriends  = "not_friends"
	P2PCallRefusedUnavailable = "unavailable"
	P2PCallRefusedInCall      = "already_in_call"
	P2PCallRefusedFailed      = "failed"
)

// E2EE operations
const (
	OpDeviceKeyChange  = "device_key_change"
	OpPrekeyLow        = "prekey_low"
	OpGroupSessionNew  = "group_session_new"
	OpDeviceListUpdate = "device_list_update"
)

// Soundboard operations
const (
	OpSoundboardCreate = "soundboard_sound_create"
	OpSoundboardUpdate = "soundboard_sound_update"
	OpSoundboardDelete = "soundboard_sound_delete"
	OpSoundboardPlay   = "soundboard_play"
)

// Badge operations
const (
	OpBadgeAssign   = "badge_assign"
	OpBadgeUnassign = "badge_unassign"
)

// ReadyData is the payload sent to a client on initial connection.
type ReadyData struct {
	// SessionID identifies THIS connection among the user's other devices. Echoed back in
	// events that only one device may act on (see p2p_call_accept's accepted_by).
	SessionID     string   `json:"session_id"`
	OnlineUserIDs []string `json:"online_user_ids"`
	// The sidebar list verbatim. It used to be a parallel ReadyServerItem struct carrying only
	// id/name/icon_url, which silently dropped `verified` and `e2ee_enabled` — and ready is the only
	// path that populates this list on the client, so both were always missing.
	Servers         []models.ServerListItem `json:"servers"`
	MutedServerIDs  []string                `json:"muted_server_ids"`
	MutedChannelIDs []string                `json:"muted_channel_ids"`
	PrefStatus      string                  `json:"pref_status"`
	// VoiceOwnership: this server binds a call to the app that joined it (voice_join intent, scoped
	// and replayable leaves, /api/voice/self). A client only relies on those when this is set.
	VoiceOwnership bool `json:"voice_ownership"`
	GroupCalls     bool `json:"group_calls"`
	// CallMove: a running DM or group call can be moved to another of the user's devices.
	CallMove bool `json:"call_move"`
	GroupDMs bool `json:"group_dms"`
	// Stickers: this server takes sticker_id in a send and has /api/stickers.
	Stickers bool `json:"stickers"`
}

type PresenceData struct {
	UserID string `json:"user_id"`
	Status string `json:"status"`
	IsAuto bool   `json:"is_auto,omitempty"`

	// PrefStatus is the user's own pick, on the copy sent to their own devices only: told to anyone
	// else, an invisible pick would read "connected, hiding".
	PrefStatus string `json:"pref_status,omitempty"`
}

type TypingData struct {
	ChannelID string `json:"channel_id"`
}

// TypingUser is who types, as the readers know them.
type TypingUser struct {
	UserID      string `json:"user_id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name,omitempty"` // empty when the user has set none
}

type TypingStartData struct {
	TypingUser
	ChannelID string `json:"channel_id"`
}

type DMTypingStartData struct {
	TypingUser
	DMChannelID string `json:"dm_channel_id"`
}

// ─── Voice Event Data ───

type VoiceJoinData struct {
	ChannelID  string `json:"channel_id"`
	IsMuted    bool   `json:"is_muted,omitempty"`
	IsDeafened bool   `json:"is_deafened,omitempty"`
	// Intent is VoiceIntentJoin or VoiceIntentReassert; empty is a join (clients before ownership).
	Intent string `json:"intent,omitempty"`
	// JoinID names the join that started the app's call: new on a join, the call's own on a re-assert.
	JoinID string `json:"join_id,omitempty"`
	// Per-join proof for background speech. Never broadcast it.
	ActivityKey string `json:"activity_key,omitempty"`
	// Age of the last local activity in this call. Omitted means no observation.
	ActivityAgeMS *int64 `json:"activity_age_ms,omitempty"`
}

// A voice_join's intent. A join is the user (or the app on their behalf) asking for this call, and
// takes it over from another app of theirs. A re-assert is an app telling the server it is still in
// the call it had — after a websocket reconnect or an SFU drop — and never takes a call from another.
const (
	VoiceIntentJoin     = "join"
	VoiceIntentReassert = "reassert"
)

// VoiceLeaveData — the call the app is leaving. Empty for clients before ownership: any call of theirs.
// LeaveID names this leave: the app sends it over the websocket and over HTTP, and the server acts
// on it once, so the copy that arrives second cannot end a call made in between.
type VoiceLeaveData struct {
	ChannelID string `json:"channel_id,omitempty"`
	LeaveID   string `json:"leave_id,omitempty"`
	// JoinID names the join of the call being left (VoiceJoinData.JoinID).
	JoinID string `json:"join_id,omitempty"`
	// Reason is one of models.VoiceAppLeaveReasons, for the admin log.
	Reason string `json:"reason,omitempty"`
}

// VoiceReplacedData names the call the app no longer holds.
type VoiceReplacedData struct {
	JoinID    string `json:"join_id,omitempty"`
	ChannelID string `json:"channel_id"`
}

// VoiceDisconnectData scopes a refusal to a join, including a later call in the same channel.
type VoiceDisconnectData struct {
	JoinID string `json:"join_id,omitempty"`
}

// VoiceJoinedData names the join the server applied.
type VoiceJoinedData struct {
	ChannelID string `json:"channel_id"`
	JoinID    string `json:"join_id"`
}

// VoiceStateUpdateRequestData — nil pointer = no change (partial update).
type VoiceStateUpdateRequestData struct {
	IsMuted     *bool `json:"is_muted,omitempty"`
	IsDeafened  *bool `json:"is_deafened,omitempty"`
	IsStreaming *bool `json:"is_streaming,omitempty"`
	// Camera presence is scoped to the owning app's current channel join.
	IsCameraOn *bool  `json:"is_camera_on,omitempty"`
	ChannelID  string `json:"channel_id,omitempty"`
	JoinID     string `json:"join_id,omitempty"`
	// The quality ceiling chosen for this share. Sent alongside is_streaming.
	ShareQuality *string `json:"share_quality,omitempty"`
}

// VoiceAdminStateUpdateData — admin server mute/deafen request.
type VoiceAdminStateUpdateData struct {
	TargetUserID     string `json:"target_user_id"`
	IsServerMuted    *bool  `json:"is_server_muted,omitempty"`
	IsServerDeafened *bool  `json:"is_server_deafened,omitempty"`
}

type VoiceMoveUserData struct {
	TargetUserID    string `json:"target_user_id"`
	TargetChannelID string `json:"target_channel_id"`
}

type VoiceDisconnectUserData struct {
	TargetUserID string `json:"target_user_id"`
}

// VoiceForceMoveData — server tells client to switch to a different channel.
type VoiceForceMoveData struct {
	ChannelID string `json:"channel_id"`
	// ServerID is the target channel's server; a self-move can cross servers, and the client must
	// not guess it from the server on screen.
	ServerID string `json:"server_id"`
	// ChannelName titles the voice tab: the client only knows the channels of the server on screen.
	ChannelName string `json:"channel_name"`
	// Seq numbers the move; a voice_move_fallback names the move it gives up on by it.
	Seq uint64 `json:"seq,omitempty"`
	// Handover: the server is handing this move to the app's native engine, which a phone's page may be
	// too asleep to follow; the page waits for the engine or for a voice_move_fallback. Otherwise it moves now.
	Handover bool `json:"handover,omitempty"`
}

// VoiceMoveFallbackData names the move whose hand-over the native engine did not follow in time.
type VoiceMoveFallbackData struct {
	Seq         uint64 `json:"seq"`
	ChannelID   string `json:"channel_id"`
	ServerID    string `json:"server_id"`
	ChannelName string `json:"channel_name"`
}

// VoiceModerationUpdateData is a member's server mute and deafen as stored after a change.
type VoiceModerationUpdateData struct {
	ServerID       string `json:"server_id"`
	UserID         string `json:"user_id"`
	ServerMuted    bool   `json:"server_muted"`
	ServerDeafened bool   `json:"server_deafened"`
}

// VoiceStateUpdateBroadcast — broadcast payload when a user's voice state changes.
type VoiceStateUpdateBroadcast struct {
	UserID           string `json:"user_id"`
	ChannelID        string `json:"channel_id"`
	ChannelName      string `json:"channel_name,omitempty"` // set on "join" — feeds cross-server voice popups
	ServerID         string `json:"server_id,omitempty"`    // set on "join" — attributes the entry to a server
	Username         string `json:"username"`
	DisplayName      string `json:"display_name"`
	AvatarURL        string `json:"avatar_url"`
	IsMuted          bool   `json:"is_muted"`
	IsDeafened       bool   `json:"is_deafened"`
	IsStreaming      bool   `json:"is_streaming"`
	IsCameraOn       bool   `json:"is_camera_on"`
	ShareQuality     string `json:"share_quality,omitempty"`
	IsServerMuted    bool   `json:"is_server_muted"`
	IsServerDeafened bool   `json:"is_server_deafened"`
	Action           string `json:"action"` // "join", "leave", "update"
}

// VoiceStatesSyncData — bulk voice state sync sent on connection.
type VoiceStatesSyncData struct {
	States        []VoiceStateItem `json:"states"`
	ChannelTimers map[string]int64 `json:"channel_timers"` // channelID → start time (Unix ms)
}

// VoiceServerStatesSyncData replaces one server's voice states on the client, leaving its other
// servers alone. Sent when what a member may see changes, so channels they lost view of disappear.
type VoiceServerStatesSyncData struct {
	ServerID      string           `json:"server_id"`
	States        []VoiceStateItem `json:"states"`
	ChannelTimers map[string]int64 `json:"channel_timers"`
}

// VoiceChannelTimerStartData — channel went from 0 → 1 participant; clients render duration from started_at.
type VoiceChannelTimerStartData struct {
	ChannelID string `json:"channel_id"`
	StartedAt int64  `json:"started_at"` // Unix ms
}

// VoiceChannelTimerStopData — channel emptied; clients clear the duration display.
type VoiceChannelTimerStopData struct {
	ChannelID string `json:"channel_id"`
}

// VoiceMessageDeleteData — id + channel_id so clients can locate the row.
type VoiceMessageDeleteData struct {
	ID        string `json:"id"`
	ChannelID string `json:"channel_id"`
}

// VoiceStateItem mirrors models.VoiceState without creating a ws -> models dependency.
type VoiceStateItem struct {
	UserID           string `json:"user_id"`
	ChannelID        string `json:"channel_id"`
	ChannelName      string `json:"channel_name"`
	ServerID         string `json:"server_id"`
	Username         string `json:"username"`
	DisplayName      string `json:"display_name"`
	AvatarURL        string `json:"avatar_url"`
	IsMuted          bool   `json:"is_muted"`
	IsDeafened       bool   `json:"is_deafened"`
	IsStreaming      bool   `json:"is_streaming"`
	IsCameraOn       bool   `json:"is_camera_on"`
	ShareQuality     string `json:"share_quality,omitempty"`
	IsServerMuted    bool   `json:"is_server_muted"`
	IsServerDeafened bool   `json:"is_server_deafened"`
}

// ScreenShareWatchData — client tells server they started/stopped watching a screen share.
type ScreenShareWatchData struct {
	StreamerUserID string `json:"streamer_user_id"`
	Watching       bool   `json:"watching"`
}

// ScreenShareViewerUpdateData — broadcast when viewer count changes for a screen share.
type ScreenShareViewerUpdateData struct {
	StreamerUserID string `json:"streamer_user_id"`
	ChannelID      string `json:"channel_id"`
	ViewerCount    int    `json:"viewer_count"`
	ViewerUserID   string `json:"viewer_user_id"` // who joined/left
	Action         string `json:"action"`         // "join" or "leave"
}

// VoiceAFKKickData — sent to user before AFK disconnect.
type VoiceAFKKickData = models.VoiceAFKKick

// ─── P2P Call Event Data ───

// P2PCallRungData names the devices whose CallKit is ringing the call: an iOS app on one of them
// leaves answering to CallKit, any other shows its own incoming-call screen. Empty when no CallKit rang
// (do-not-disturb, invisible, no VoIP token).
type P2PCallRungData struct {
	CallID           string   `json:"call_id"`
	CallKitDeviceIDs []string `json:"callkit_device_ids"`
}

type P2PCallInitiateData struct {
	ReceiverID string `json:"receiver_id"`
	CallType   string `json:"call_type"` // "voice" or "video"
}

type P2PCallAcceptData struct {
	CallID string `json:"call_id"`
}

type P2PCallDeclineData struct {
	CallID string `json:"call_id"`
}

type P2PCallResumeData struct {
	CallID string `json:"call_id"`
}

// P2PCallAdoptData names the call and the page instance that ran it.
type P2PCallAdoptData struct {
	CallID     string `json:"call_id"`
	InstanceID string `json:"instance_id"`
}

// CallMovedData names the call and which of its moves this was: an app holding a later one ignores it.
type CallMovedData struct {
	CallID  string `json:"call_id"`
	MoveSeq int    `json:"move_seq"`
}

// P2PCallErrorData says why a p2p_call_initiate started no call.
type P2PCallErrorData struct {
	ReceiverID string `json:"receiver_id"`
	Reason     string `json:"reason"`
}

// P2PCallEndData — hang-up. CallID is optional: an old client sends none, and the server then
// ends whatever call the user is in (the old behaviour).
type P2PCallEndData struct {
	CallID string `json:"call_id,omitempty"`

	// InstanceID is set only by a page hanging up the call the page before it ran (an iOS
	// reload): that page's instance holds the call. It is the client's word, not proof — any app
	// of the user could name the owner. That is the intended limit: the owner check stops a stale
	// app ending an answered call by accident (stale apps never send this), it is not a security
	// boundary, and it never lets anyone end another user's call.
	InstanceID string `json:"instance_id,omitempty"`
}
