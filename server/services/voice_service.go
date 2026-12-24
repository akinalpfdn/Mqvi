// Package services — VoiceService interface, struct, and construction.
//
// Method implementations are split across concern-based files in this package:
//
//	voice_token.go       — LiveKit token generation (voice + screen share)
//	voice_state.go       — join/leave/update channel + state queries
//	voice_admin.go       — server mute/deafen, move, force-disconnect
//	voice_screenshare.go — screen share viewer tracking
//	voice_lifecycle.go   — orphan/AFK sweeps + LiveKit participant removal
//	voice_e2ee.go        — per-room SFrame passphrase helpers
//	voice_egress.go      — who is told about a voice change, in order (per-server queue)
//	voice_visibility.go  — voice state filtered to what a member may see
//	voice_mic_health.go  — client reports of a microphone that stopped sending
//
// All files share the single `voiceService` struct and its single `sync.RWMutex`,
// so the concerns can cross-read each other's state without lock-ordering risk.
package services

import (
	"context"
	"sync"
	"time"

	"github.com/livekit/protocol/livekit"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"
)

// ─── ISP Interfaces ───

// ChannelGetter retrieves channel info. Satisfied by repository.ChannelRepository.
type ChannelGetter interface {
	GetByID(ctx context.Context, id string) (*models.Channel, error)
}

// LiveKitInstanceGetter retrieves LiveKit instances. GetByID is needed because a channel stores
// the id it is bound to, not the credentials — see resolveRoomInstance.
type LiveKitInstanceGetter interface {
	GetByServerID(ctx context.Context, serverID string) (*models.LiveKitInstance, error)
	GetByID(ctx context.Context, id string) (*models.LiveKitInstance, error)
	// Only the routing question is needed here. Registering a server on an instance is somebody
	// else's job and answers to a different rule, so this interface does not see it.
	GetPlatformInstanceForRegion(ctx context.Context, region string) (*models.LiveKitInstance, error)
}

// ChannelBindingStore persists which instance a channel's room lives on. Separate from
// LiveKitInstanceGetter because it answers a different question — not "what is this instance" but
// "where is this call happening" — and only the restart path needs it.
//
// Optional: a nil store keeps the binding in memory only, which is correct behaviour with a single
// instance and is what the service tests run with.
type ChannelBindingStore interface {
	GetChannelBinding(ctx context.Context, channelID string) (string, error)
	SetChannelBinding(ctx context.Context, channelID, instanceID string) error
	ClearChannelBinding(ctx context.Context, channelID, instanceID string) error
}

// ChannelRoomNameStore persists the room name a rotation gave a channel (see roomNameFor). Optional:
// a nil store keeps rotated names in memory only, which is what the service tests run with.
type ChannelRoomNameStore interface {
	// GetChannelRoomName returns pkg.ErrNotFound for a channel that was never rotated.
	GetChannelRoomName(ctx context.Context, channelID string) (string, error)
	SetChannelRoomName(ctx context.Context, channelID, roomName string) error
}

// OnlineUserChecker checks connected users. Used by orphan state cleanup.
type OnlineUserChecker interface {
	GetOnlineUserIDs() []string
}

// AFKTimeoutGetter retrieves a server's AFK timeout. Satisfied by repository.ServerRepository.
type AFKTimeoutGetter interface {
	GetByID(ctx context.Context, serverID string) (*models.Server, error)
}

// ServerMembershipChecker answers whether a user is a member of a server. Implemented by the server
// repository.
type ServerMembershipChecker interface {
	IsMember(ctx context.Context, serverID, userID string) (bool, error)
}

// ─── VoiceService Interface ───

type VoiceService interface {
	DMCallVoice
	GenerateToken(ctx context.Context, userID, username, displayName, channelID string) (*models.VoiceTokenResponse, error)
	RequestVoiceToken(ctx context.Context, userID, username, displayName string, req models.VoiceTokenRequest) (*models.VoiceTokenResponse, error)
	GenerateScreenShareToken(ctx context.Context, userID, username, displayName, channelID string) (*models.VoiceTokenResponse, error)
	// RecordScreenShareFallback logs a client-side drop from the native capture path to the
	// browser one. Fire-and-forget: the share already succeeded, so nothing waits on this.
	RecordScreenShareFallback(userID, channelID, engine, reason, detail string)
	// RecordScreenShareStop logs a share that ended without the user pressing stop.
	RecordScreenShareStop(userID, channelID, engine, reason, detail string, aliveMs int64)
	// RecordNoiseReductionFailure logs a mic denoiser that would not attach on a client. Also
	// fire-and-forget: the call is unaffected, the user is just unfiltered.
	RecordNoiseReductionFailure(userID, channelID, engine, reason, detail string)
	// RecordMicHealth logs a client's report that its microphone died or came back. Fire-and-forget.
	RecordMicHealth(userID string, report models.MicHealthReport)
	// JoinVoice and LeaveVoice act for one app on the call their join id names. An empty app is a
	// client before ownership, with the rules it had.
	JoinVoice(join ws.VoiceJoin) error
	LeaveVoice(leave ws.VoiceLeave) bool
	// VoiceSelf is the user's call as one app of theirs sees it: where, and whether it is that app's.
	// joinID is the call the app holds, if any.
	VoiceSelf(userID, app, joinID string) models.VoiceSelf
	// DisconnectUserFromServer and DisconnectUserFromChannel remove the user from voice only while
	// they are still there — a caller acting on an earlier snapshot must not end a call elsewhere.
	DisconnectUserFromServer(userID, serverID string, why leaveWhy) bool
	DisconnectUserFromChannel(userID, channelID string, why leaveWhy) bool
	// UpdateStateFrom applies an app's mute, deafen and share to the user's call, only if it is that
	// app's. An empty app is a client that binds no call to an app.
	UpdateStateFrom(userID, app string, data ws.VoiceStateUpdateRequestData) error
	UpdateUserProfile(userID, username, displayName, avatarURL string)
	GetChannelParticipants(channelID string) []models.VoiceState
	VoiceChatSession(channelID string) (int64, []string)
	GetServerParticipants(serverID string) []models.VoiceState
	GetUserVoiceState(userID string) *models.VoiceState
	// GetAllVoiceStates is every state on the platform, unfiltered: platform-admin views only.
	GetAllVoiceStates() []models.VoiceState
	// VisibleVoiceStates is the voice state of serverIDs that userID may see, with the timers of
	// those channels. Avatars are unsigned.
	VisibleVoiceStates(ctx context.Context, userID string, serverIDs []string) ([]models.VoiceState, map[string]int64)
	// ReadyVoiceStates is VisibleVoiceStates for the websocket ready sync, with each server's place
	// in its voice event order; ResyncVoiceSince repairs what moved past it before the sync went out.
	ReadyVoiceStates(ctx context.Context, userID string, serverIDs []string) ([]models.VoiceState, map[string]int64, map[string]uint64)
	ResyncVoiceSince(userID string, mark map[string]uint64)
	// Resync*Visibility re-send members the voice state they may see after a permission change.
	ResyncChannelVisibility(serverID, channelID string)
	ResyncServerVisibility(serverID string)
	// Begin/Abort/FinishChannelDelete bracket a voice channel's delete (see VoiceChannelDeleteHooks).
	BeginChannelDelete(serverID, channelID string)
	AbortChannelDelete(serverID, channelID string)
	FinishChannelDelete(serverID, channelID, actorID string)
	ResyncUserVisibility(serverID, userID string)
	// SyncServerStatesToUser pushes a server's in-progress voice participants +
	// channel timers to one user (used on server join so a newcomer sees active
	// calls without reconnecting).
	SyncServerStatesToUser(userID, serverID string)
	// SetOnChannelEmpty installs a callback fired (in a goroutine) whenever the
	// channel transitions to zero participants. Used by voiceMessageService to
	// purge the ephemeral chat for that channel.
	SetOnChannelEmpty(fn func(channelID string, session int64))
	// SetOnJoined installs a callback fired after every successful voice join, whether the
	// websocket's own or a deferred one completed in the background (see deferJoin).
	SetOnJoined(fn func(userID, serverID string))
	// SetVoiceModerationReader installs the store of members' server mute and deafen, read at every join,
	// token and permission rebuild. Wired once at startup.
	SetVoiceModerationReader(r voiceModerationReader)
	DisconnectUser(userID, actorID string)
	GetStreamCount(channelID string) int
	voiceModerationSessions
	MoveUser(ctx context.Context, moverUserID, targetUserID, targetChannelID string) error
	AdminDisconnectUser(ctx context.Context, disconnecterUserID, targetUserID string) error
	// Live permission enforcement (S3): re-apply effective voice permissions at the SFU for
	// users already in voice after a permission-affecting change. Fire-and-forget.
	EnforceChannelVoicePermissions(channelID string)
	EnforceServerVoicePermissions(serverID string)
	EnforceUserVoicePermissions(userID string)
	// CheckJoinedParticipant is told of a LiveKit participant_joined webhook for roomName, channelID's room:
	// a connection that does not hold what it should (made on an older token) is written. Memory only; the
	// write is asynchronous.
	CheckJoinedParticipant(serverID, channelID, roomName string, participant *livekit.ParticipantInfo, createdAt int64)
	// GetUserVoiceChannelID returns the user's active voice channel ID (empty if not in voice).
	// Satisfies UserVoiceChannelProvider for ChannelService sidebar visibility.
	GetUserVoiceChannelID(userID string) string
	WatchScreenShare(viewerUserID, streamerUserID string, watching bool)
	GetScreenShareViewerCount(streamerUserID string) int
	GetScreenShareStats() (streamers int, viewers int)
	CleanupViewersForStreamer(streamerUserID string)
	UpdateActivity(userID, app string)
	NativeSpeech(userID, key string, micActive bool)
	StartOrphanCleanup()
	StartAFKChecker()
	StartLiveKitReconciliation()
	// Stop ends the background sweeps and the hand-overs waiting out their grace. Called at shutdown.
	Stop()
	SetAppLogger(logger VoiceAppLogger)
}

// VoiceAppLogger writes structured logs. ISP interface to avoid importing services.AppLogService.
type VoiceAppLogger interface {
	Log(level models.LogLevel, category models.LogCategory, userID, serverID *string, message string, metadata map[string]string)
}

// forceMoveGrant is a one-time permission bypass for a force-moved user.
// Consumed by GenerateToken and expires after 30 seconds as a safety net.
type forceMoveGrant struct {
	channelID string
	expiresAt time.Time
}

// maxScreenShares caps simultaneous screen shares per voice channel.
// 0 disables the cap.
const maxScreenShares = 0

type voiceService struct {
	explicitPlatformRooms bool
	removals              map[removalKey]*roomRemovals  // guarded by mu (voice_removals.go)
	dmCalls               map[string]string             // user -> accepted DM call, guarded by mu
	states                map[string]*models.VoiceState // userID -> VoiceState
	roomPassphrases       map[string]string             // roomName -> E2EE SFrame passphrase
	clientRegions         map[string]string             // userID -> edge region of their last voice token request (one entry per user)
	screenShareViewers    map[string]map[string]bool    // streamerUserID -> set of viewerUserIDs
	forceMoveGrants       map[string]forceMoveGrant     // userID -> one-time bypass (consumed on token gen)
	moveSeq               uint64                        // last move number, seeded with the start time so it grows across restarts; under mu
	couriers              map[string]*moveCourier       // userID -> the courier handing their engine a move (voice_move_courier.go); under mu
	courierTiming         courierTiming                 // the courier's pace (defaultCourierTiming)
	stopped               chan struct{}                 // closed by Stop: background goroutines return
	stopOnce              sync.Once                     // closes stopped once
	startedAt             time.Time                     // this process's start: the moved-in mark speaks only for sessions before it
	moderation            voiceModerationReader         // members' stored server mute / deafen (voice_moderation)
	moderationMu          sync.Mutex                    // one SyncVoiceModeration at a time: each reads the row, then applies it
	offlineSince          map[string]time.Time          // userID -> first seen offline (grace period tracking)
	livekitAbsentSince    map[string]time.Time          // userID -> first seen absent from the LiveKit room (reconcile grace)
	sfuPresentAt          map[string]time.Time          // userID -> when the SFU last confirmed a websocket-less user present (orphan sweep re-check throttle)
	channelStartedAt      map[string]time.Time          // channelID -> moment the channel went from 0→1 participant
	channelInstances      map[string]string             // channelID -> LiveKit instance id, claimed by the first token request
	// channelID -> userID. A token has been minted but the websocket join has not arrived yet.
	// Without this the channel looks empty during the LiveKit handshake, which both leaks bindings
	// (a token nobody uses pins the channel forever) and lets the last person leaving release a
	// binding out from under someone who is still connecting.
	pendingJoins map[string]map[string]pendingJoin
	// Guarded by roomNamesMu, not mu: room names are read from paths that run under mu or inside
	// egress hooks (channel delete), and a cache miss reads the store.
	roomNamesMu sync.Mutex
	// channelID -> LiveKit room name, filled on first use (see roomNameFor).
	roomNames map[string]string
	// room name -> a room a channel left because an intruder was in it (see rotateRoom).
	retiredRooms   map[string]retiredRoom
	onChannelEmpty func(string, int64)           // optional callback fired (async) on N→0 — installed via SetOnChannelEmpty
	onJoined       func(userID, serverID string) // optional, after every successful join — SetOnJoined
	mu             sync.RWMutex

	channelGetter    ChannelGetter
	livekitGetter    LiveKitInstanceGetter
	bindingStore     ChannelBindingStore
	permResolver     ChannelPermResolver
	hub              ws.Broadcaster
	egress           *voiceEgress
	onlineChecker    OnlineUserChecker
	afkTimeoutGetter AFKTimeoutGetter
	encryptionKey    []byte // AES-256-GCM for LiveKit credential decryption
	appLogger        VoiceAppLogger
	urlSigner        FileURLSigner
	membership       ServerMembershipChecker
	roomNameStore    ChannelRoomNameStore

	// Ends, leave ids and takeovers of the users' calls. Guarded by mu.
	calls voiceCallMemory
	// Caps the leave rows a user can cause by joining and leaving at will. Has its own lock.
	leaveLog leaveLogBudget

	// One join per user, from the first read through any background retries. Guarded by mu.
	joinAttempts    map[string]joinAttempt
	joinGeneration  uint64
	joinRetryDelays []time.Duration

	// The one writer of participants' permission and server-deafen attribute (voice_participant_writer.go).
	participants *participantWriter
	// Members' Speak as last read, valid until a permission change in its scope (voice_speak_ledger.go).
	speaks *speakLedger
	// Participant sids the sweep had written for having neither a session nor a token in their room
	// (voice_connection_check.go). Guarded by mu.
	writtenConnections map[string]bool
	// Whether LiveKit's join webhooks arrive from each instance.
	webhooks *webhookWatch
}

type VoiceOption func(*voiceService)

// WithExplicitPlatformRooms is installed before turning off automatic room
// creation on the SFU. Customer-managed instances retain their own policy.
func WithExplicitPlatformRooms() VoiceOption {
	return func(s *voiceService) { s.explicitPlatformRooms = true }
}

func NewVoiceService(
	channelGetter ChannelGetter,
	livekitGetter LiveKitInstanceGetter,
	bindingStore ChannelBindingStore,
	permResolver ChannelPermResolver,
	hub ws.Broadcaster,
	serverOnline ServerOnlineLister,
	visibility VoiceVisibilityResolver,
	onlineChecker OnlineUserChecker,
	afkTimeoutGetter AFKTimeoutGetter,
	encryptionKey []byte,
	urlSigner FileURLSigner,
	membership ServerMembershipChecker,
	roomNameStore ChannelRoomNameStore,
	options ...VoiceOption,
) VoiceService {
	s := &voiceService{
		states:             make(map[string]*models.VoiceState),
		roomPassphrases:    make(map[string]string),
		clientRegions:      make(map[string]string),
		screenShareViewers: make(map[string]map[string]bool),
		forceMoveGrants:    make(map[string]forceMoveGrant),
		// Milliseconds, not nanoseconds: the page reads the number in JavaScript, exact only below 2^53.
		moveSeq:            uint64(time.Now().UnixMilli()),
		couriers:           make(map[string]*moveCourier),
		courierTiming:      defaultCourierTiming,
		stopped:            make(chan struct{}),
		startedAt:          time.Now(),
		offlineSince:       make(map[string]time.Time),
		livekitAbsentSince: make(map[string]time.Time),
		sfuPresentAt:       make(map[string]time.Time),
		channelStartedAt:   make(map[string]time.Time),
		channelInstances:   make(map[string]string),
		pendingJoins:       make(map[string]map[string]pendingJoin),
		removals:           make(map[removalKey]*roomRemovals),
		roomNames:          make(map[string]string),
		retiredRooms:       make(map[string]retiredRoom),
		channelGetter:      channelGetter,
		bindingStore:       bindingStore,
		livekitGetter:      livekitGetter,
		permResolver:       permResolver,
		hub:                hub,
		onlineChecker:      onlineChecker,
		afkTimeoutGetter:   afkTimeoutGetter,
		encryptionKey:      encryptionKey,
		urlSigner:          urlSigner,
		membership:         membership,
		roomNameStore:      roomNameStore,
		joinAttempts:       make(map[string]joinAttempt),
		calls:              newVoiceCallMemory(),
		joinRetryDelays:    defaultJoinRetryDelays,
		speaks:             newSpeakLedger(),
		writtenConnections: make(map[string]bool),
		webhooks:           newWebhookWatch(),
	}
	for _, opt := range options {
		opt(s)
	}
	s.egress = newVoiceEgress(hub, serverOnline, visibility, urlSigner, func(message string, metadata map[string]string) {
		s.logWarn(models.LogCategoryVoice, nil, message, metadata)
	})
	s.egress.retry = s.retryResync
	s.participants = newParticipantWriter(s, s, s.reportParticipantWriteFailure, s.stopped)
	return s
}

// reportParticipantWriteFailure puts a participant write the SFU kept refusing in the admin log: shown
// muted or deafened while the SFU lets them speak or hear, until the next sweep writes it again.
func (s *voiceService) reportParticipantWriteFailure(identity, channelID string, err error) {
	s.logError(models.LogCategoryVoice, &identity, "participant rights not written to LiveKit after retries", map[string]string{
		"channel_id": channelID, "error": err.Error(),
	})
}

func (s *voiceService) SetAppLogger(logger VoiceAppLogger) {
	s.appLogger = logger
}

// SetOnChannelEmpty installs a callback fired (in a goroutine) on N→0 transitions.
// Set once at wiring time; not safe to call concurrently with voice operations.
func (s *voiceService) SetOnChannelEmpty(fn func(channelID string, session int64)) {
	s.onChannelEmpty = fn
}

// SetOnJoined installs a callback fired after every successful join. Set once at wiring time.
func (s *voiceService) SetOnJoined(fn func(userID, serverID string)) {
	s.onJoined = fn
}

func (s *voiceService) SetVoiceModerationReader(r voiceModerationReader) {
	s.moderation = r
}

// logError writes a structured error log if appLogger is set.
func (s *voiceService) logError(category models.LogCategory, userID *string, message string, metadata map[string]string) {
	if s.appLogger != nil {
		s.appLogger.Log(models.LogLevelError, category, userID, nil, message, metadata)
	}
}

// logWarn writes a structured warning log if appLogger is set.
func (s *voiceService) logWarn(category models.LogCategory, userID *string, message string, metadata map[string]string) {
	if s.appLogger != nil {
		s.appLogger.Log(models.LogLevelWarn, category, userID, nil, message, metadata)
	}
}

// Stop ends the background sweeps and the hand-overs waiting out their grace. Safe to call twice.
func (s *voiceService) Stop() {
	s.stopOnce.Do(func() { close(s.stopped) })
}

// wait sleeps for d; false when the service stopped first.
func (s *voiceService) wait(d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return true
	case <-s.stopped:
		return false
	}
}

// every runs sweep on each tick of interval until the service stops.
func (s *voiceService) every(interval time.Duration, sweep func()) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			sweep()
		case <-s.stopped:
			return
		}
	}
}
