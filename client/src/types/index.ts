/**
 * Application-wide TypeScript types.
 * Mirrors backend Go structs. Naming: PascalCase, no "I" prefix.
 */

// ──────────────────────────────────
// User
// ──────────────────────────────────
export type UserStatus = "online" | "idle" | "dnd" | "offline";

export type User = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  wallpaper_url?: string | null;
  status: UserStatus;
  custom_status: string | null;
  email: string | null;
  language: string;
  dm_privacy: "everyone" | "message_request" | "friends_only";
  /** Own account only: whether reads in 1:1 DMs are shared, both ways. */
  read_receipts?: boolean;
  /** Own account only: whether strangers find this user by name and in suggestions. Missing from an older server. */
  can_be_suggested?: boolean;
  is_platform_admin: boolean;
  has_seen_download_prompt: boolean;
  has_seen_welcome: boolean;
  /** The user hid the onboarding guide conversation. */
  guide_hidden?: boolean;
  /** Soft-delete or tombstone marker. Null when active. */
  deleted_at?: string | null;
  /** True when the user is a tombstone (anonymized, irreversible). */
  is_hard_deleted?: boolean;
  created_at: string;
};

// ──────────────────────────────────
// Onboarding guide
// ──────────────────────────────────
export type GuideStepId = "community" | "message" | "voice" | "friend" | "profile" | "roles" | "app";

/** GET /api/users/me/guide. A step, once done, stays done. */
export type GuideState = {
  steps: Record<GuideStepId, boolean>;
  hidden: boolean;
};

// ──────────────────────────────────
// Channel
// ──────────────────────────────────
export type ChannelType = "text" | "voice";

export type Channel = {
  id: string;
  name: string;
  type: ChannelType;
  category_id: string | null;
  topic: string | null;
  position: number;
  user_limit: number;
  bitrate: number;
  created_at: string;
};

// ──────────────────────────────────
// Category
// ──────────────────────────────────
export type Category = {
  id: string;
  server_id: string;
  name: string;
  position: number;
};

/** Grouped structure returned by GET /api/channels. */
export type CategoryWithChannels = {
  category: Category;
  channels: Channel[];
};

// ──────────────────────────────────
// Reaction
// ──────────────────────────────────

/** Grouped emoji reaction info. */
export type ReactionGroup = {
  emoji: string;
  count: number;
  users: string[]; // user IDs
};

// ──────────────────────────────────
// Channel Permission Override
// ──────────────────────────────────

/**
 * Discord-style channel permission override.
 * - allow: bits added to role's default permissions
 * - deny: bits removed from role's default permissions
 * - Both 0: inherit (role defaults apply)
 */
export type ChannelPermissionOverride = {
  channel_id: string;
  role_id: string;
  allow: number;
  deny: number;
};

// ──────────────────────────────────
// Message
// ──────────────────────────────────

/** A sticker as its keeper's picker shows it. */
export type Sticker = {
  id: string;
  file_url: string;
  width: number;
  height: number;
  animated: boolean;
  /** Of the picture's bytes. Only on the user's own. */
  sha256?: string;
};

/** The sticker a message is. Removed: an admin took it down, and only admins get its address. */
export type MessageSticker = Sticker & { removed?: boolean };

/** A group of saved stickers. One can be in several, or in none. */
export type StickerPack = { id: string; name: string; sticker_ids: string[] };

/** Everything a user saved, newest first, and the packs that group it. `recent` holds ids, last used first. */
export type StickerLibrary = {
  /** Goes up with every change, on any device. */
  revision: number;
  stickers: Sticker[];
  packs: StickerPack[];
  recent: string[];
  limits: {
    max_edge: number;
    min_edge: number;
    max_bytes: number;
    max_animated_bytes: number;
    max_duration_ms: number;
    max_packs: number;
    max_per_user: number;
  };
};

/** The library, or only what changed since a revision: what was added, what is `gone`, and the changed packs. */
export type StickerNews = StickerLibrary & { full: boolean; gone: string[]; pack_order: string[] };

/** One change to it, which took the library from one revision to the next. */
export type StickerChange = { from: number; to: number; pack?: StickerPack; sticker?: Sticker };

/**
 * Reply preview info. If the referenced message was deleted,
 * author and content are null ("Original message was deleted").
 */
export type MessageReference = {
  id: string;
  author: User | null;
  content: string | null;
  /** The message is a sticker, and its content only stand-in text. */
  sticker?: boolean;
};

/** Where one change sits in its conversation's change log. Absent on a message read back in a page. */
export type ChangePosition = {
  change_seq?: number;
  /** The conversation's change before this one: not holding it means something was missed. */
  prev_seq?: number;
};

export type Message = ChangePosition & {
  id: string;
  channel_id: string;
  user_id: string;
  /** Transient — set by backend on WS broadcast for cross-server notification routing */
  server_id?: string;
  content: string | null;
  edited_at: string | null;
  created_at: string;
  reply_to_id: string | null;
  referenced_message: MessageReference | null;
  author: User;
  attachments: Attachment[];
  mentions: string[];
  role_mentions: string[];
  reactions: ReactionGroup[];
  /** The message is this sticker, and its content only stand-in text. */
  sticker?: MessageSticker;
  encryption_version: EncryptionVersion; // 0=plaintext, 1=E2EE
  ciphertext?: string | null;
  sender_device_id?: string | null;
  e2ee_metadata?: string | null;
  /** Client-only: decrypted file keys */
  e2ee_file_keys?: import("../crypto/fileEncryption").EncryptedFileMeta[];
  /** The sender's idempotency key, on every copy the server stored it with; rows of an older cache lack it. */
  client_nonce?: string;
};

export type Attachment = {
  id: string;
  message_id: string;
  filename: string;
  file_url: string;
  file_size: number | null;
  mime_type: string | null;
  /** Companion preview. Absent on attachments predating thumbnails and on types with no preview. */
  thumb_url?: string | null;
  thumb_width?: number | null;
  thumb_height?: number | null;
};

/** Ephemeral voice channel chat message. Wiped server-side on N→0. */
export type VoiceMessage = {
  session_id?: string;
  reply_to_id?: string | null;
  referenced_message?: MessageReference | null;
  reactions?: ReactionGroup[];
  id: string;
  channel_id: string;
  user_id: string;
  content: string | null;
  edited_at: string | null;
  created_at: string;
  author: User;
  attachments: VoiceMessageAttachment[];
};

export type VoiceMessageAttachment = {
  id: string;
  voice_message_id: string;
  filename: string;
  file_url: string;
  file_size: number;
  mime_type: string | null;
};

/** Cursor-based pagination response. */
export type PageOf<T> = {
  messages: T[];
  has_more: boolean;
  /** The cursor's message is gone: the empty page says nothing about what lies before it. */
  cursor_missing?: boolean;
  /** The change log's head when the page was read. A server without the log does not send it. */
  changes_seq?: number;
};

export type MessagePage = PageOf<Message>;

/** What changed in a conversation after a position. */
export type ChangesOf<T> = {
  created?: T[];
  /** Edited, reacted to or pinned, as they are now. */
  edited: T[];
  deleted: string[];
  pins_changed?: boolean;
  /** The position the answer reaches. */
  seq: number;
  has_more: boolean;
  /** False when the log no longer tells everything since the position asked after. */
  complete: boolean;
};

// ──────────────────────────────────
// Role
// ──────────────────────────────────
export type Role = {
  id: string;
  name: string;
  color: string;
  position: number;
  permissions: number;
  is_default: boolean;
  is_owner: boolean;
  mentionable: boolean;
};

// ──────────────────────────────────
// Member (User + Roles)
// ──────────────────────────────────

/** Member info with roles and computed effective_permissions.
 *  deleted_at + is_hard_deleted are present when the user is soft-deleted/tombstoned;
 *  members are filtered out of GetAll, but historical references (e.g. message authors
 *  fetched via member lookup) carry these fields so the UI can render "[deleted user]". */
export type MemberWithRoles = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  status: UserStatus;
  custom_status: string | null;
  created_at: string;
  deleted_at?: string | null;
  is_hard_deleted?: boolean;
  roles: Role[];
  effective_permissions: number;
};

/** Badge template created by the badge admin. created_by becomes null when the
 *  creating admin is hard-deleted (ON DELETE SET NULL — migration 060). */
export type Badge = {
  id: string;
  name: string;
  icon: string;
  icon_type: "builtin" | "custom";
  color1: string;
  color2: string | null;
  created_by: string | null;
  created_at: string;
};

/** A badge assigned to a specific user. assigned_by becomes null when the
 *  assigning admin is hard-deleted. */
export type UserBadge = {
  id: string;
  user_id: string;
  badge_id: string;
  assigned_by: string | null;
  assigned_at: string;
  badge?: Badge;
};

export type Ban = {
  user_id: string;
  username: string;
  reason: string;
  banned_by: string;
  created_at: string;
};

// ──────────────────────────────────
// Invite
// ──────────────────────────────────
export type Invite = {
  code: string;
  created_by: string | null;
  max_uses: number;
  uses: number;
  expires_at: string | null;
  created_at: string;
  creator_username: string;
  creator_display_name: string | null;
};

// ──────────────────────────────────
// Pin
// ──────────────────────────────────

/** Pinned message with full message data and pinner info. */
export type PinnedMessage = {
  id: string;
  message_id: string;
  channel_id: string;
  pinned_by: string;
  created_at: string;
  message: Message;
  pinned_by_user: User | null;
};

// ──────────────────────────────────
// Voice
// ──────────────────────────────────

/** Ephemeral voice state (in-memory only, not persisted to DB). */
export type VoiceState = {
  user_id: string;
  channel_id: string;
  /** Cached channel name — feeds the server-hover voice presence popup. */
  channel_name?: string;
  /** Parent server — used for F5 recovery and server-scoped filtering. */
  server_id?: string;
  username: string;
  display_name: string;
  avatar_url: string;
  is_muted: boolean;
  is_deafened: boolean;
  is_streaming: boolean;
  is_camera_on?: boolean;
  /** Quality ceiling the sharer chose ("720p"/"1080p"); empty when not sharing. */
  share_quality?: string;
  /** Server-wide mute by admin */
  is_server_muted: boolean;
  /** Server-wide deafen by admin */
  is_server_deafened: boolean;
};

/** LiveKit token response from POST /api/voice/token. */
export type VoiceTokenResponse = {
  room_name?: string;
  token: string;
  url: string;
  channel_id: string;
  /** Room-level E2EE passphrase (SFrame). Generated server-side. */
  e2ee_passphrase?: string;
  /** This user's key for authenticating move hand-overs (hex); only the native engines use it. */
  move_key?: string;
};

/**
 * A voice_join's intent. A join asks for the call and takes it over from another app of the user; a
 * re-assert tells the server this app is still in the call it had, and never takes one from another.
 */
export type VoiceJoinIntent = "join" | "reassert";

/** Why this app leaves its voice call, for the admin log. Mirrors the server's closed set (models.VoiceAppLeaveReasons). */
export type VoiceLeaveReason =
  | "hang_up"
  | "tab_closed"
  | "dm_call"
  | "channel_switch"
  | "switch_fallback"
  | "rejoin_failed"
  | "connect_failed"
  | "ended_by_system"
  | "server_removed"
  | "signed_out"
  | "session_expired";

/** A switch's own leave: the room swapped under the call, or left first and joined after, which can fail. */
export type VoiceSwitchLeaveReason = Extract<VoiceLeaveReason, "channel_switch" | "switch_fallback">;

/** GET /api/voice/self — the user's own call as this app sees it. */
export type VoiceSelf = {
  channel_id?: string;
  server_id?: string;
  /** "this": this app holds the call; "other": another app of the user does; "none": not in voice. */
  owner: "this" | "other" | "none";
  /** Why the last call ended, for a user not in voice: rejoin a reaped call, never one ended on purpose. */
  ended?: "left" | "removed" | "reaped";
  afk?: { join_id?: string; channel_id: string; channel_name: string; server_name: string };
};

/** voice_state_update WS event payload. */
export type VoiceStateUpdateData = {
  user_id: string;
  channel_id: string;
  /** Present on "join" — server attribution + channel name for the voice popup. */
  channel_name?: string;
  server_id?: string;
  username: string;
  display_name: string;
  avatar_url: string;
  is_muted: boolean;
  is_deafened: boolean;
  is_streaming: boolean;
  is_camera_on?: boolean;
  /** Quality ceiling the sharer chose ("720p"/"1080p"); empty when not sharing. */
  share_quality?: string;
  is_server_muted: boolean;
  is_server_deafened: boolean;
  action: "join" | "leave" | "update";
};

/** A member's server mute and deafen in one server, kept until a moderator lifts them. */
export type VoiceModeration = {
  server_muted: boolean;
  server_deafened: boolean;
};

/** The flags a moderator sets; an omitted one is left as it is. */
export type VoiceModerationChange = {
  server_muted?: boolean;
  server_deafened?: boolean;
};

/** voice_moderation_update WS event payload: the member's flags as stored after a change. */
export type VoiceModerationUpdateData = VoiceModeration & {
  server_id: string;
  user_id: string;
};

// ──────────────────────────────────
// DM (Direct Messages)
// ──────────────────────────────────

/** DM channel with the other participant's user info. */
export type DMPreview = {
  /** Decoded on this client, never part of the shell snapshot. */
  decrypted?: boolean;
  id: string;
  user_id: string;
  edited_at: string | null;
  kind: "text" | "encrypted" | "message" | "file" | "audio" | "image" | "video" | "call";
  content?: string;
  /** The message is a sticker, and its content only stand-in text. */
  sticker?: boolean;
  call_meta?: CallMeta | null;
};

export type DMChannelWithUser = {
  last_message?: DMPreview;
  id: string;
  other_user: User;
  e2ee_enabled: boolean;
  status: "accepted" | "pending";
  initiated_by: string | null;
  created_at: string;
  last_message_at: string | null;
  is_pinned: boolean;
  is_muted: boolean;
  /** Server-side unread, so a badge cleared on one device is cleared on the others too. */
  unread_count: number;
  /** How far the other participant has received and read it. Only the channel list says so. */
  peer_delivered?: DMPeerMark;
  peer_read?: DMPeerMark;
};

export type CallMeta = {
  caller_id: string;
  call_type: "voice" | "video";
  outcome: "completed" | "missed" | "declined";
  duration_sec: number;
};

export type DMMessage = ChangePosition & {
  id: string;
  dm_channel_id: string;
  user_id: string;
  content: string | null;
  edited_at: string | null;
  created_at: string;
  reply_to_id: string | null;
  is_pinned: boolean;
  /** "text" (default) or "call" — a system call-log entry. */
  message_type?: string;
  call_meta?: CallMeta | null;
  author: User;
  attachments: DMAttachment[];
  reactions: ReactionGroup[];
  /** The message is this sticker, and its content only stand-in text. */
  sticker?: MessageSticker;
  referenced_message: MessageReference | null;
  encryption_version: EncryptionVersion; // 0=plaintext, 1=E2EE
  ciphertext?: string | null;
  sender_device_id?: string | null;
  e2ee_metadata?: string | null;
  /** Client-only: decrypted file keys */
  e2ee_file_keys?: import("../crypto/fileEncryption").EncryptedFileMeta[];
  /** The sender's idempotency key, on every copy the server stored it with; rows of an older cache lack it. */
  client_nonce?: string;
  /** Own messages only: the other participant's app has received it (the double tick). */
  delivered?: boolean;
  /** Own messages only: the other participant has read it and both share their reads (the blue tick). */
  read?: boolean;
};

export type DMAttachment = {
  id: string;
  dm_message_id: string;
  filename: string;
  file_url: string;
  file_size: number | null;
  mime_type: string | null;
};

/** How far one participant has received or read a conversation: every message up to and including this one. */
export type DMPeerMark = {
  message_id: string;
  created_at: string;
};

/** The dm_delivered and dm_read_receipt events. */
export type DMPeerMarkEvent = DMPeerMark & { dm_channel_id: string };

export type DMMessagePage = PageOf<DMMessage>;

// ──────────────────────────────────
// Friendship
// ──────────────────────────────────

/**
 * Friendship record with the other user's info.
 * status: "pending" | "accepted" | "blocked"
 */
export type FriendshipWithUser = {
  id: string;
  status: "pending" | "accepted" | "blocked";
  created_at: string;
  user_id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  user_status: UserStatus;
  user_custom_status: string | null;
};

export type FriendRequestsResponse = {
  incoming: FriendshipWithUser[];
  outgoing: FriendshipWithUser[];
};

export type FriendRelation = "none" | "friend" | "incoming" | "outgoing";

/** Somebody a few typed letters found. */
export type FoundPerson = {
  user_id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  relation: FriendRelation;
  /** The open request between the two. */
  request_id?: string;
};

/** Somebody the user may know, and why. */
export type FriendSuggestion = {
  user_id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  mutual_friends: number;
  same_group: boolean;
  same_server: boolean;
};

// ──────────────────────────────────
// DM call lifecycle (wire names retained for compatibility)
// ──────────────────────────────────

export type P2PCallType = "voice" | "video";

export type P2PCallStatus = "ringing" | "active" | "ended";

/** DM call with both caller and receiver info. */
export type GroupCallInfo = {
  id: string;
  membership_id: string;
  name: string;
  roomId?: string;
  rejoinKey?: string;
  participants: { user_id: string; username: string; display_name: string | null; avatar_url: string | null }[];
};

export type P2PCall = {
  group?: GroupCallInfo;
  id: string;
  caller_id: string;
  caller_username: string;
  caller_display_name: string | null;
  caller_avatar: string | null;
  receiver_id: string;
  receiver_username: string;
  receiver_display_name: string | null;
  receiver_avatar: string | null;
  call_type: P2PCallType;
  status: P2PCallStatus;
  created_at: string;
  /**
   * The caller's connection that placed the call. Present only on the caller's own copy: their
   * OTHER devices see the outgoing call too and must recognise it as not theirs, instead of
   * negotiating a second, competing WebRTC session. Absent from a server that predates it.
   */
  initiated_by?: string;
  /** The running app that dialled; unlike the session it survives a reconnect. */
  initiated_by_instance?: string;
  /** In the caller's own copy only: its key to hang up without the socket (native layer). */
  end_key?: string;
  /** Goes with end_key: milliseconds between the native layer's keep-alives (string on the wire). */
  keep_alive_ms?: string;
  /** When an answered call began. Sent to an app adopting it, taking it over or reading where it runs. */
  accepted_at?: string;
  /** Goes with end_key: which of the call's moves gave it to this app. Absent when it never moved. */
  move_seq?: number;
  /** In the answer to a move only: the native layer's key back into the room while the page sleeps. */
  rejoin_key?: string;
};


// ──────────────────────────────────
// Platform Admin
// ──────────────────────────────────

/** LiveKit instance info for admin panel (credentials stay on backend). */
export type LiveKitInstanceAdmin = {
  id: string;
  url: string;
  is_platform_managed: boolean;
  server_count: number;
  max_servers: number;
  hetzner_server_id: string;
  /** Where the instance physically is. Empty means unknown — still usable, just never chosen for proximity. */
  region: string;
  created_at: string;
};

export type CreateLiveKitInstanceRequest = {
  url: string;
  api_key: string;
  api_secret: string;
  max_servers: number;
  hetzner_server_id?: string;
  region?: string;
};

export type UpdateLiveKitInstanceRequest = {
  url?: string;
  api_key?: string;
  api_secret?: string;
  max_servers?: number;
  hetzner_server_id?: string;
  region?: string;
};

/** Parsed Prometheus metrics from LiveKit instance. */
export type LiveKitInstanceMetrics = {
  goroutines: number;
  memory_used: number;
  room_count: number;
  participant_count: number;
  track_publish_count: number;
  track_subscribe_count: number;
  bytes_in: number;
  bytes_out: number;
  packets_in: number;
  packets_out: number;
  nack_total: number;
  cpu_pct: number;
  bw_in_bps: number;
  bw_out_bps: number;
  hetzner_avail: boolean;
  screen_share_count: number;
  screen_share_viewers: number;
  fetched_at: string;
  available: boolean;
};

/** Aggregated historical metrics for a time period (SQL aggregate). */
export type MetricsHistorySummary = {
  period: string;
  sample_count: number;
  peak_participants: number;
  avg_participants: number;
  peak_rooms: number;
  avg_rooms: number;
  peak_memory_bytes: number;
  avg_memory_bytes: number;
  peak_cpu_pct: number;
  avg_cpu_pct: number;
  peak_bandwidth_in_bps: number;
  avg_bandwidth_in_bps: number;
  peak_bandwidth_out_bps: number;
  avg_bandwidth_out_bps: number;
  peak_goroutines: number;
  avg_goroutines: number;
};

/** Single time-series data point for charts. */
export type MetricsTimeSeriesPoint = {
  ts: string;
  cpu_pct: number;
  bw_in: number;
  bw_out: number;
  participants: number;
  memory_bytes: number;
  screen_shares: number;
};

/** Server info for platform admin panel (single SQL query with stats). */
export type AdminServerListItem = {
  id: string;
  name: string;
  icon_url: string | null;
  owner_id: string;
  owner_username: string;
  created_at: string;
  is_platform_managed: boolean;
  livekit_instance_id: string | null;
  member_count: number;
  channel_count: number;
  message_count: number;
  storage_mb: number;
  last_activity: string | null;
  /** Discovery admin flags. */
  verified: boolean;
  featured: boolean;
  discovery_blocked: boolean;
  /** Set when the server is soft-deleted. */
  deleted_at?: string | null;
  /** True when the server was soft-deleted by admin (owner cannot restore). */
  deleted_by_admin?: boolean;
};

/** User info for platform admin panel (correlated subquery pattern). */
export type AdminUserListItem = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  is_platform_admin: boolean;
  created_at: string;
  status: string;
  last_activity: string | null;
  message_count: number;
  storage_mb: number;
  quota_bytes: number;
  owned_self_servers: number;
  owned_mqvi_servers: number;
  member_server_count: number;
  ban_count: number;
  is_platform_banned: boolean;
  /** Set when the user is soft-deleted or tombstoned. */
  deleted_at?: string | null;
  /** True when admin-initiated. */
  deleted_by_admin?: boolean;
  /** True when tombstoned (anonymized, not restorable). */
  is_hard_deleted?: boolean;
};

// ──────────────────────────────────
// Admin Reports
// ──────────────────────────────────
export type ReportAttachment = {
  id: string;
  report_id: string;
  filename: string;
  file_url: string;
  file_size: number | null;
  mime_type: string | null;
  created_at: string;
};

export type AdminReportListItem = {
  id: string;
  reporter_id: string;
  reported_user_id: string;
  reason: string;
  description: string;
  status: string;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
  reporter_username: string;
  reporter_display_name: string | null;
  reported_username: string;
  reported_display_name: string | null;
  /** Message-level reports only. excerpt_source: "server" = snapshot of stored plaintext,
   *  "client" = reporter-supplied (E2EE), null = no text. */
  message_id: string | null;
  dm_message_id: string | null;
  voice_message_id: string | null;
  group_dm_message_id?: string | null;
  message_excerpt: string | null;
  excerpt_source: "server" | "client" | null;
  /** The reported message is this sticker. Gone from a closed report once nobody uses it. */
  sticker?: MessageSticker;
  attachments: ReportAttachment[];
};

/** A sticker an admin took from everybody; its file cannot be uploaded, and only admins see the picture. */
export type RemovedSticker = Sticker & {
  removed_at: string;
  removed_by_username: string | null;
  report_id: string | null;
  reason: string | null;
  description: string | null;
  reported_username: string | null;
};

export type ServerReportAttachment = {
  id: string;
  server_report_id: string;
  filename: string;
  file_url: string;
  file_size: number | null;
  mime_type: string | null;
  created_at: string;
};

export type AdminServerReportItem = {
  id: string;
  reporter_id: string;
  server_id: string;
  reason: string;
  description: string;
  status: string;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
  reporter_username: string;
  server_name: string;
  attachments: ServerReportAttachment[];
};

// ──────────────────────────────────
// App Logs (Admin)
// ──────────────────────────────────
// Feedback
export type FeedbackType = "bug" | "suggestion" | "question" | "other";
export type FeedbackStatus = "open" | "in_progress" | "resolved" | "closed";

export type FeedbackAttachment = {
  id: string;
  ticket_id: string;
  reply_id?: string | null;
  filename: string;
  file_url: string;
  file_size?: number | null;
  mime_type?: string | null;
};

export type FeedbackTicket = {
  id: string;
  user_id: string;
  type: FeedbackType;
  subject: string;
  content: string;
  status: FeedbackStatus;
  created_at: string;
  updated_at: string;
  username?: string;
  display_name?: string | null;
  reply_count?: number;
  // Admin list only: the requesting admin has unseen non-admin activity on this ticket.
  is_unread?: boolean;
  attachments?: FeedbackAttachment[];
};

export type FeedbackReply = {
  id: string;
  ticket_id: string;
  user_id: string;
  is_admin: boolean;
  content: string;
  created_at: string;
  username?: string;
  display_name?: string | null;
  attachments?: FeedbackAttachment[];
};

// ──────────────────────────────────
export type AppLogLevel = "error" | "warn" | "info";
export type AppLogCategory =
  | "voice"
  | "video"
  | "screen_share"
  | "noise_reduction"
  | "mic"
  | "ws"
  | "auth"
  | "general"
  | "feedback"
  | "livekit"
  | "cleaner"
  | "callkit"
  | "apns"
  | "pip"
  | "soundboard"
  | "client";

export type AppLog = {
  id: string;
  level: AppLogLevel;
  category: AppLogCategory;
  user_id: string | null;
  server_id: string | null;
  message: string;
  metadata: string;
  created_at: string;
  username: string | null;
  display_name: string | null;
};

// ──────────────────────────────────
// WebSocket
// ──────────────────────────────────
export type WSMessage = {
  ws_sample?: number;
  op: string;
  d: unknown;
  receipts_only?: boolean;
  thread_only?: boolean;
  append_only?: boolean;
  /** Server ID — injected by BroadcastToServer for server-scoped events */
  server_id?: string;
};

// ──────────────────────────────────
// API Response
// ──────────────────────────────────
export type APIResponse<T = unknown> = {
  success: boolean;
  data?: T;
  error?: string;
  code?: string;
  /** HTTP status of the final attempt, set by the API client (0 = no response). Never sent by the server. */
  httpStatus?: number;
};

// ──────────────────────────────────
// Auth

/** One signed-in device on the active-devices screen. Location fields are the last seen values. */
export type DeviceSession = {
  id: string;
  platform: "windows" | "macos" | "linux" | "android" | "ios" | "web" | null;
  /** "desktop" | "mobile" for the apps, the browser's name on the web. */
  device_label: string | null;
  ip: string | null;
  city: string | null;
  /** ISO 3166-1 alpha-2. */
  country: string | null;
  created_at: string;
  last_active: string;
  is_current: boolean;
};
// ──────────────────────────────────
export type LoginRequest = {
  username: string;
  password: string;
};

export type RegisterRequest = {
  username: string;
  password: string;
  display_name?: string;
  email?: string;
  language?: string;
};

export type AuthTokens = {
  access_token: string;
  refresh_token: string;
  file_token: string;
  user: User;
};

// ──────────────────────────────────
// Server
// ──────────────────────────────────

export type Server = {
  id: string;
  name: string;
  icon_url: string | null;
  owner_id: string;
  is_public: boolean;
  e2ee_enabled: boolean;
  approval_required: boolean;
  /** Discovery metadata (owner-editable). */
  description?: string | null;
  banner_url?: string | null;
  category?: string | null;
  /** Platform-admin discovery flags. */
  verified?: boolean;
  featured?: boolean;
  livekit_instance_id: string | null;
  afk_timeout_minutes: number;
  member_count: number;
  /** Soft-delete marker. Null when active. */
  deleted_at?: string | null;
  /** User ID who soft-deleted (owner or admin). */
  deleted_by?: string | null;
  /** True when the server was soft-deleted by an admin (owner cannot restore). */
  deleted_by_admin?: boolean;
  created_at: string;
};

/** A pending request to join an approval-required server (admin approval queue). */
export type JoinRequest = {
  server_id: string;
  user_id: string;
  invite_code?: string | null;
  created_at: string;
  username: string;
  display_name?: string | null;
  avatar_url?: string | null;
};

/** Lightweight server info for sidebar rendering (WS ready + GET /api/servers). */
export type ServerListItem = {
  id: string;
  name: string;
  icon_url: string | null;
  verified?: boolean;
  /**
   * `undefined` is a real state — a server older than this client does not send the field, and the
   * code reads that as "unknown" rather than "off". Required-but-nullable rather than optional so
   * both stay true: the wire can omit it, but a hand-written literal cannot, and forgetting it in
   * one branch is a compile error rather than a value indistinguishable from an old server.
   *
   * Build these with toServerListItem(). Operationally: upgrade the server before the clients.
   */
  e2ee_enabled: boolean | undefined;
  /** Same convention: `undefined` from a server older than this client means "unknown". */
  owner_id: string | undefined;
};

/**
 * host_type:
 * - "mqvi_hosted": Platform-managed LiveKit instance
 * - "self_hosted": User provides their own LiveKit URL/key/secret
 */
export type CreateServerRequest = {
  name: string;
  host_type: "mqvi_hosted" | "self_hosted";
  livekit_url?: string;
  livekit_key?: string;
  livekit_secret?: string;
};

export type JoinServerRequest = {
  invite_code: string;
};

// ──────────────────────────────────
// E2EE (End-to-End Encryption)
// ──────────────────────────────────

/** 0 = plaintext (legacy), 1 = E2EE (Signal Protocol / Sender Key) */
export type EncryptionVersion = 0 | 1;

/** Own device info (full detail) from GET /api/devices. */
export type DeviceInfo = {
  id: string;
  user_id: string;
  device_id: string;
  display_name: string | null;
  identity_key: string;
  signed_prekey: string;
  signed_prekey_id: number;
  signed_prekey_signature: string;
  registration_id: number;
  last_seen_at: string;
  created_at: string;
};

/** Public device info visible to other users (no private keys). */
export type DevicePublicInfo = {
  device_id: string;
  display_name: string | null;
  identity_key: string;
  created_at: string;
  last_seen_at: string;
};

/**
 * X3DH prekey bundle for establishing shared secret.
 * one_time_prekey can be null if pool is exhausted (falls back to 3-DH).
 */
export type PreKeyBundleResponse = {
  device_id: string;
  registration_id: number;
  identity_key: string;
  signing_key: string | null;       // Ed25519 public — for signed prekey verification
  signed_prekey_id: number;
  signed_prekey: string;
  signed_prekey_signature: string;
  one_time_prekey_id: number | null;
  one_time_prekey: string | null;
};

/** Encrypted key backup stored on server. */
export type KeyBackupResponse = {
  id: string;
  user_id: string;
  version: number;
  algorithm: string;
  encrypted_data: string;
  nonce: string;
  salt: string;
  created_at: string;
  updated_at: string;
};

/** Channel Sender Key group session. */
export type ChannelGroupSessionResponse = {
  id: string;
  channel_id: string;
  sender_user_id: string;
  sender_device_id: string;
  session_id: string;
  session_data: string;
  message_index: number;
  created_at: string;
};

/** Per-device encrypted envelope for DM (Signal Protocol). */
export type EncryptedEnvelope = {
  sender_device_id: string;
  recipient_device_id?: string;
  message_type: number;   // 2=Whisper, 3=PreKey
  ciphertext: string;     // base64 encoded
};

/** Sender Key envelope for group messages (single ciphertext for all members). */
export type SenderKeyEnvelope = {
  sender_device_id: string;
  distribution_id: string;
  ciphertext: string;     // base64 encoded
};

/** Full E2EE message payload parsed from JSON body in handler layer. */
export type EncryptedMessagePayload = {
  encryption_version: 1;
  sender_device_id: string;
  encrypted_content: EncryptedEnvelope[] | SenderKeyEnvelope;
  mentions: string[];
  reply_to_id?: string;
};

/** Encrypted file metadata (included in encrypted payload — server cannot see). */
export type EncryptedAttachmentMeta = {
  key: string;           // AES-256-GCM key (base64)
  iv: string;            // Initialization vector (base64)
  filename: string;
  mime_type: string;
  original_size: number;
  digest: string;        // SHA-256 hash (hex)
};

/** URL Open Graph metadata (server-side fetch with SSRF protection). */
export type LinkPreview = {
  url: string;
  title: string | null;
  description: string | null;
  image_url: string | null;
  site_name: string | null;
  favicon_url: string | null;
};

// ──────────────────────────────────
// Soundboard
// ──────────────────────────────────

export type SoundboardSound = {
  can_use_in_call?: boolean;
  id: string;
  server_id: string;
  name: string;
  emoji: string | null;
  file_url: string;
  file_size: number;
  duration_ms: number;
  uploaded_by: string;
  created_at: string;
  uploader_username?: string;
  uploader_display_name?: string;
};

export type SoundboardPlayEvent = (
  | { channel_id: string; call_id?: never }
  | { call_id: string; channel_id?: never }
) & {
  sound_id: string;
  sound_name: string;
  sound_url: string;
  user_id: string;
  username: string;
  server_id: string;
};

/**
 * Outcome of a store mutation whose caller shows the server's own refusal text.
 *
 * Moderation and approval endpoints answer with something specific and worth reading ("cannot kick
 * a member with a higher role"); a bare boolean would force a generic message in its place.
 */
export type MutationResult = { ok: boolean; error?: string };
