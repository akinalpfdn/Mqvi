package ws

import (
	"context"
	"encoding/json"
	"log"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/akinalp/mqvi/models"
)

// ─── Interface Segregation ───
//
// Hub capabilities split into focused interfaces (ISP):
// - Broadcaster: event publishing (used by most services)
// - UserStateProvider: online user queries (message, p2p_call)
// - ClientManager: connection management (server, member)
//
// Composed interfaces:
// - BroadcastAndOnline = Broadcaster + UserStateProvider
// - BroadcastAndManage = Broadcaster + ClientManager
// - EventPublisher = all three (ws package + main wire-up)

// Broadcaster publishes events over WebSocket.
type Broadcaster interface {
	BroadcastToAll(event Event)
	BroadcastToAllExcept(excludeUserID string, event Event)
	BroadcastToUser(userID string, event Event)
	BroadcastToUsers(userIDs []string, event Event)
	BroadcastToServer(serverID string, event Event)
	BroadcastToServerExcept(serverID, excludeUserID string, event Event)
	// BroadcastToUserApp sends to the connections of one running app of the user; an empty app
	// means all of the user's connections.
	BroadcastToUserApp(userID, app string, event Event)
}

// UserStateProvider queries connected user state.
type UserStateProvider interface {
	IsOnline(userID string) bool
	GetOnlineUserIDs() []string
	GetOnlineUserIDsForServer(serverID string) []string
	GetOnlineCountsForServers(serverIDs []string) map[string]int
}

// ClientManager manages WebSocket client connections.
type ClientManager interface {
	SetInvisible(userID string, invisible bool)
	DisconnectUser(userID string)
	// RevokeAuthSessions tells the user's connections from these device sessions they were
	// signed out, then closes them.
	RevokeAuthSessions(userID string, authSessionIDs []string)
	// RevokeAuthSessionsExcept does the same for every connection not from one of keep.
	RevokeAuthSessionsExcept(userID string, keep ...string)
	// RetagAuthSession moves the user's connections from one device session to another, for a
	// device whose session was replaced while its sockets stayed open (password change).
	RetagAuthSession(userID, from, to string)
	// SetUserInfo replaces the profile typing and voice events carry for the user.
	SetUserInfo(userID, username, displayName, avatarURL string)
	AddClientServerID(userID, serverID string)
	RemoveClientServerID(userID, serverID string)
}

// BroadcastAndOnline — used by MessageService, P2PCallService.
type BroadcastAndOnline interface {
	Broadcaster
	UserStateProvider
}

// BroadcastAndManage — used by ServerService, MemberService.
type BroadcastAndManage interface {
	Broadcaster
	ClientManager
}

// PresencePeerRegistrar records a relationship that carries presence — a friendship or a DM —
// on both users' live connections.
//
// Without it, a relationship formed mid-session would not carry presence until one side
// reconnected, because each connection loads its peer list once at connect.
type PresencePeerRegistrar interface {
	AddPresencePeer(userA, userB string)
	// RemovePresencePeer drops the entitlement when the relationship ends — unfriend or block.
	// A shared server still entitles them; only the friend/DM half is withdrawn.
	RemovePresencePeer(userA, userB string)
}

// PresenceAudienceProvider answers who is entitled to see a user's presence change.
type PresenceAudienceProvider interface {
	GetPresenceAudience(userID string) []string
}

// EventPublisher is the full Hub interface. Used in ws package and main wire-up.
type EventPublisher interface {
	Broadcaster
	UserStateProvider
	ClientManager
	PresenceAudienceProvider
	PresencePeerRegistrar
}

// UserConnectionCallback is called on first-connect.
// Second arg is unused (kept for signature compatibility).
type UserConnectionCallback func(userID, _ string)

// UserDisconnectCallback is called when a user's last connection closes. The audience is captured
// before the connection is torn out of the hub — afterwards the user is no longer in h.clients and
// it could not be derived at all, so nobody would learn they went offline.
type UserDisconnectCallback func(userID string, audience []string)

// SessionDisconnectCallback fires on EVERY connection close, with the connection that died.
// A call is owned by a connection, not a user — see p2pCallService.HandleSessionDisconnect.
type SessionDisconnectCallback func(userID, sessionID string, nativeMedia bool)

// ─── Voice Callback Types ───

// VoiceJoin is a voice_join as the service needs it: who, from which app, and what for.
type VoiceJoin struct {
	// Reply targets the requesting socket for clients without an app identity.
	Reply       func(Event)
	UserID      string
	Username    string
	DisplayName string // may be empty if the user hasn't set one
	AvatarURL   string
	ChannelID   string
	IsMuted     bool
	IsDeafened  bool
	// App is the sending app (Client.voiceApp); empty for a client that does not bind calls to apps.
	App string
	// Intent is VoiceIntentJoin or VoiceIntentReassert; empty is a join.
	Intent string
	// JoinID is VoiceJoinData.JoinID; empty for clients before join ids.
	JoinID        string
	ActivityKey   string
	ActivityAgeMS *int64
}

// VoiceJoinCallback — user wants to join a voice channel.
// It returns true when the join was refused (not authorized), so the hub can tell the connection that
// asked — not every device of the user — to drop the room it believes it is in.
type VoiceJoinCallback func(join VoiceJoin) (refused bool)

// VoiceLeave is an app of the user leaving voice. ChannelID and JoinID name the call it leaves and
// LeaveID this leave; all are empty for clients before ownership.
type VoiceLeave struct {
	UserID    string
	App       string // as VoiceJoin.App
	ChannelID string
	LeaveID   string
	JoinID    string
	Reason    string // the app's word for why (models.VoiceAppLeaveReasons), for the admin log only
}

type VoiceLeaveCallback func(leave VoiceLeave)

// VoiceStateUpdateCallback — user changed local media state.
// Nil pointers mean "no change" (partial update).
// app is the sending app (Client.voiceApp): only the app holding the call may change it.
type VoiceStateUpdateCallback func(userID, app string, data VoiceStateUpdateRequestData)

// PresenceManualUpdateCallback — user's visible presence changed (a pick, an auto-idle flip, or a
// connection coming or going). status is what others see; prefStatus is the user's own pick, which only
// a manual change (isAuto false) persists and which only the user's own devices may be told.
type PresenceManualUpdateCallback func(userID, status, prefStatus string, isAuto bool)

// VoiceAdminStateUpdateCallback — admin server-muted/deafened a user.
// Nil pointers mean "no change" (partial update).
type VoiceAdminStateUpdateCallback func(adminUserID, targetUserID string, isServerMuted, isServerDeafened *bool)

// VoiceMoveUserCallback — authorized user moved someone between voice channels.
type VoiceMoveUserCallback func(moverUserID, targetUserID, targetChannelID string)

// VoiceDisconnectUserCallback — authorized user kicked someone from voice.
type VoiceDisconnectUserCallback func(disconnecterUserID, targetUserID string)

// ScreenShareWatchCallback — user started/stopped watching a screen share.
type ScreenShareWatchCallback func(viewerUserID, streamerUserID string, watching bool)

// VoiceActivityCallback — client reports activity (mouse/keyboard/VAD/screen share).
type VoiceActivityCallback func(userID, app string)

// ─── P2P Call Callback Types ───

// P2PCallInitiateCallback returns a P2PCallRefused* reason when no call started, "" otherwise.
type P2PCallInitiateCallback func(callerID, sessionID, instanceID, deviceID string, data P2PCallInitiateData) string
type P2PCallAcceptCallback func(userID, sessionID, instanceID, deviceID string, data P2PCallAcceptData)
type P2PCallDeclineCallback func(userID, instanceID, deviceID string, data P2PCallDeclineData)
type P2PCallEndCallback func(userID, instanceID, deviceID, callID string)
type P2PCallResumeCallback func(userID, sessionID, instanceID, callID string)
type P2PCallAdoptCallback func(userID, sessionID, instanceID, deviceID string, data P2PCallAdoptData)

// ChannelTypingCallback — typing indicator in a server channel.
// Wired in main.go: only from someone who can post in the channel, to its online readers.
type ChannelTypingCallback func(user TypingUser, channelID string)

// ─── DM Callback Types ───

// DMTypingCallback — typing indicator in a DM channel.
// Wired in main.go: looks up DM channel member, broadcasts to the other user.
type DMTypingCallback func(user TypingUser, dmChannelID string)

// cachedUserInfo holds user info cached at WS connect time.
// Avoids DB lookups for typing/voice broadcasts.
type cachedUserInfo struct {
	Username    string
	DisplayName string
	AvatarURL   string
	changes     uint64 // profile changes heard since startup, see cacheConnectingUser
}

// Hub manages all WebSocket connections (Observer pattern).
// A single goroutine processes register/unregister via channels.
type Hub struct {
	// clients: userID -> set of Client connections (multi-tab support)
	clients map[string]map[*Client]bool

	// serverClients: serverID -> set of Client connections for that server's members.
	// Maintained in sync with client.serverIDs and h.clients.
	// Enables O(server_size) BroadcastToServer instead of O(total_clients).
	// Protected by mu (same lock as clients).
	serverClients map[string]map[*Client]bool

	// handshakes: connections not registered yet, with what changed for their user meanwhile
	handshakes map[string]map[*Client]*missedChanges

	mu sync.RWMutex

	draining bool // protected by mu, closes admission before waiting for upgraded sockets
	sockets  sync.WaitGroup

	register       chan *Client
	unregister     chan *Client
	connectionLogs chan connectionLog

	// seq: monotonic counter for outbound event ordering
	seq atomic.Int64

	// userInfos: cached user info for typing/voice broadcasts
	userInfos map[string]cachedUserInfo
	userMu    sync.RWMutex

	// invisibleUsers: users with "offline" (invisible) status who are still connected.
	// Protected by mu (same lock as clients).
	invisibleUsers map[string]bool

	// manualStatus: the status each connected user picked (online/idle/dnd/offline). Per user, not
	// per connection: a pick on one device holds on all of them. Seeded from pref_status by the first
	// connection, dropped with the last. Protected by mu.
	manualStatus map[string]string

	// maxConnectionsPerUser caps concurrent sockets for one account. Lives on the hub rather than
	// the handler because only the hub can enforce it: the check has to happen under the same lock
	// that registers, or it races the handshake. Protected by mu.
	//
	// 0 means unlimited, which is what an unwired hub gets — config.Load refuses a configured 0, so
	// production cannot reach that state by accident.
	maxConnectionsPerUser int

	// refusals tallies rejected connections for a periodic log. All three refusal kinds land here
	// rather than in the handler, because one of them is decided by the hub and splitting the tally
	// would mean two independent flush clocks reporting halves of the same story.
	refusals refusalCounter
	stalls   stallStats

	// Presence callbacks — set in main.go.
	// Called in separate goroutines to avoid deadlock (callback may call Broadcast
	// which needs RLock, but add/removeClient holds Lock).
	onUserFirstConnect      UserConnectionCallback
	onUserFullyDisconnected UserDisconnectCallback
	onSessionDisconnect     SessionDisconnectCallback
	onAuthSessionRetag      func(userID, from, to string)
	onAuthSessionsRevoked   func(string, func(string) bool)

	// Voice callbacks — set in main.go
	onVoiceJoin             VoiceJoinCallback
	onVoiceLeave            VoiceLeaveCallback
	onVoiceStateUpdate      VoiceStateUpdateCallback
	onVoiceAdminStateUpdate VoiceAdminStateUpdateCallback
	onVoiceMoveUser         VoiceMoveUserCallback
	onVoiceDisconnectUser   VoiceDisconnectUserCallback
	onVoiceActivity         VoiceActivityCallback

	onPresenceManualUpdate PresenceManualUpdateCallback

	// P2P Call callbacks — set in main.go
	onP2PCallInitiate P2PCallInitiateCallback
	onP2PCallAccept   P2PCallAcceptCallback
	onP2PCallDecline  P2PCallDeclineCallback
	onP2PCallEnd      P2PCallEndCallback
	onP2PCallResume   P2PCallResumeCallback
	onP2PCallAdopt    P2PCallAdoptCallback

	// Channel typing callback — set in main.go
	onChannelTyping ChannelTypingCallback
	onVoiceTyping   ChannelTypingCallback

	// DM callbacks — set in main.go
	onDMTyping DMTypingCallback

	// Screen share viewer tracking — set in main.go
	onScreenShareWatch ScreenShareWatchCallback

	// Structured app logger — set in main.go
	appLogger AppLogger
}

func NewHub() *Hub {
	return &Hub{
		clients:        make(map[string]map[*Client]bool),
		serverClients:  make(map[string]map[*Client]bool),
		register:       make(chan *Client),
		unregister:     make(chan *Client),
		connectionLogs: make(chan connectionLog, 256),
		userInfos:      make(map[string]cachedUserInfo),
		handshakes:     make(map[string]map[*Client]*missedChanges),
		invisibleUsers: make(map[string]bool),
		manualStatus:   make(map[string]string),
	}
}

// addClientToServerIndex adds a client to the serverClients index for serverID.
// MUST be called under h.mu Lock.
func (h *Hub) addClientToServerIndex(client *Client, serverID string) {
	if _, ok := h.serverClients[serverID]; !ok {
		h.serverClients[serverID] = make(map[*Client]bool)
	}
	h.serverClients[serverID][client] = true
}

// removeClientFromServerIndex removes a client from the serverClients index.
// MUST be called under h.mu Lock.
func (h *Hub) removeClientFromServerIndex(client *Client, serverID string) {
	if clients, ok := h.serverClients[serverID]; ok {
		delete(clients, client)
		if len(clients) == 0 {
			delete(h.serverClients, serverID)
		}
	}
}

// Run is the Hub's main event loop. Started as `go hub.Run()` in main.go.
func (h *Hub) Run() {
	for {
		select {
		case client := <-h.register:
			if !h.addClient(client) {
				// Over the cap or draining. Closing the socket makes ReadPump exit, which unregisters — and
				// removeClient ignores a client it never held.
				client.markClosed()
				_ = client.conn.Close()
			}

		case client := <-h.unregister:
			h.removeClient(client)
		}
	}
}

// addClient registers a new client. Fires OnUserFirstConnect for the user's
// first connection. For subsequent connections, recomputes aggregate status.
//
// Returns false during shutdown or at the connection cap, leaving the client unregistered —
// the caller closes it.
func (h *Hub) addClient(client *Client) bool {
	h.mu.Lock()
	h.endHandshakeLocked(client)
	if h.draining {
		h.mu.Unlock()
		return false
	}

	// The cap, enforced where it cannot be raced. The handler checks it too, but that check reads
	// the count and lets go, and the count does not rise until this function runs — an upgrade,
	// four DB queries and a channel hop later. Anything opening connections faster than a handshake
	// completes reads the same stale number and sails past, which made the "cap" whatever the rate
	// limiter allowed rather than what was configured. Here the check and the registration are the
	// same critical section, so there is no window at all.
	//
	// Refusing this late means closing an open socket instead of answering 429. That is the price
	// of correctness, and it is only paid by connections that raced — the ordinary over-cap connect
	// is still refused politely by the handler before the upgrade.
	//
	// Reporting the refusal instead of tearing down here keeps the socket handling in Run, so this
	// stays a pure decision about hub state and can be tested without a real connection.
	if h.maxConnectionsPerUser > 0 && len(h.clients[client.userID]) >= h.maxConnectionsPerUser {
		h.mu.Unlock()
		// Counted, never logged per event: this is the racing path, so it is the one an attacker
		// produces in volume — and it runs in Run, where a synchronous write would stall every
		// connect and disconnect on the server behind it.
		h.countRefusal(&h.refusals.atRegister)
		return false
	}

	isFirstConnection := len(h.clients[client.userID]) == 0

	// A new connection is active until its own idle detection says otherwise. The pick comes from the
	// first connection's pref_status; later ones join under the hub's, which is newer than whatever
	// their handshake read from the database.
	client.status = "online"
	if isFirstConnection {
		h.setManualStatusLocked(client.userID, client.prefStatus)
	}

	if _, ok := h.clients[client.userID]; !ok {
		h.clients[client.userID] = make(map[*Client]bool)
	}
	h.clients[client.userID][client] = true

	// Index this client by its serverIDs (set by handler.go before register).
	for _, sid := range client.serverIDs {
		h.addClientToServerIndex(client, sid)
	}

	// New connection may change aggregate (e.g. existing idle + new online = online)
	var aggregateForExisting, manual string
	if !isFirstConnection {
		aggregateForExisting = h.computeAggregateStatusLocked(client.userID)
		manual = h.manualStatusLocked(client.userID)
	}

	// Enqueue before unlocking so shutdown cannot finish ahead of this
	// registration. Only the independent consumer touches the sinks.
	h.queueConnectionLog(connectionLog{connected: true, userID: client.userID, status: client.status, connections: len(h.clients[client.userID])})
	h.mu.Unlock()

	// Callbacks run outside lock in separate goroutines to prevent deadlock
	if isFirstConnection && h.onUserFirstConnect != nil {
		userID := client.userID
		prefStatus := client.prefStatus
		go h.onUserFirstConnect(userID, prefStatus)
	} else if !isFirstConnection && h.onPresenceManualUpdate != nil {
		go h.onPresenceManualUpdate(client.userID, aggregateForExisting, manual, true)
	}

	return true
}

// removeClient unregisters a client and closes its send channel.
// Fires OnUserFullyDisconnected when the last connection closes, OnSessionDisconnect on EVERY
// one. Otherwise recomputes and broadcasts aggregate status.
func (h *Hub) removeClient(client *Client) {
	h.mu.Lock()

	var fullyDisconnected bool
	var remaining int
	var removed bool
	var userID string
	var newAggregate, manual string
	// Captured before the delete below: once the last connection is gone the user is no longer in
	// h.clients, and an audience derived afterwards would be empty — so nobody would ever learn
	// they went offline.
	var audience []string

	if clients, ok := h.clients[client.userID]; ok {
		if _, exists := clients[client]; exists {
			audience = h.presenceAudienceLocked(client.userID)
			delete(clients, client)
			client.markClosed()
			removed = true

			// Remove this client from all server indexes it belonged to.
			for _, sid := range client.serverIDs {
				h.removeClientFromServerIndex(client, sid)
			}

			remaining = len(clients)
			if remaining == 0 {
				delete(h.clients, client.userID)
				delete(h.manualStatus, client.userID)
				fullyDisconnected = true
				userID = client.userID
			} else {
				userID = client.userID
				newAggregate = h.computeAggregateStatusLocked(client.userID)
				manual = h.manualStatusLocked(client.userID)
			}
		}
	}

	if removed {
		h.queueConnectionLog(connectionLog{userID: userID, status: newAggregate, connections: remaining})
	}
	h.mu.Unlock()

	// Every connection close, not just the last. A call belongs to a CONNECTION: if only the
	// last-disconnect hook can tear it down, a user whose call-carrying socket dies while another
	// device stays signed in is left in the call forever — and, because an accepted call has no
	// ring timer, nothing ever cleans it up.
	if removed && h.onSessionDisconnect != nil {
		go func() {
			// Outside the hub lock and event loop; use a fresh, bounded context because the
			// handshake request is already over. Revoked registrations also take effect here.
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			nativeMedia := nativeMediaClaim(ctx, client.nativeMedia, client.userID, client.deviceID, client.nativeDevices)
			h.onSessionDisconnect(client.userID, client.sessionID, nativeMedia)
		}()
	}

	if fullyDisconnected && h.onUserFullyDisconnected != nil {
		go h.onUserFullyDisconnected(userID, audience)
	} else if remaining > 0 && h.onPresenceManualUpdate != nil {
		go h.onPresenceManualUpdate(userID, newAggregate, manual, true)
	}
}

// computeAggregateStatusLocked returns the status others see. A pick other than online — idle, dnd,
// invisible ("offline") — is the user's call whatever any device reports. Under online, the user is
// as active as their most active device: one in use keeps them online, all idle makes them idle.
// MUST be called under h.mu Lock/RLock.
func (h *Hub) computeAggregateStatusLocked(userID string) string {
	clients := h.clients[userID]
	if len(clients) == 0 {
		return "offline"
	}
	if manual := h.manualStatusLocked(userID); manual != "online" {
		return manual
	}
	for client := range clients {
		if client.status != "idle" {
			return "online"
		}
	}
	return "idle"
}

// manualStatusLocked returns the user's pick, online when none is recorded.
// MUST be called under h.mu Lock/RLock.
func (h *Hub) manualStatusLocked(userID string) string {
	if manual := h.manualStatus[userID]; manual != "" {
		return manual
	}
	return "online"
}

// setManualStatusLocked records the user's pick; empty means online. MUST be called under h.mu Lock.
func (h *Hub) setManualStatusLocked(userID, status string) {
	if h.manualStatus == nil {
		h.manualStatus = make(map[string]string)
	}
	if status == "" {
		status = "online"
	}
	h.manualStatus[userID] = status
}

// BroadcastToAll sends an event to all connected clients.
func (h *Hub) BroadcastToAll(event Event) {
	start := time.Now()
	event.Seq = h.seq.Add(1)

	data, err := json.Marshal(event)
	if err != nil {
		log.Printf("[ws] failed to marshal broadcast event: %v", err)
		return
	}

	beforeLock := time.Now()
	h.mu.RLock()
	lockWait := time.Since(beforeLock)
	defer h.stalls.dispatched(start, event.Op, lockWait)
	defer h.mu.RUnlock()

	for _, clients := range h.clients {
		for client := range clients {
			if !client.enqueueFrame(data, event.Op) {
				// Buffer full — slow client, disconnect
				go func(c *Client) { h.unregister <- c }(client)
			}
		}
	}
}

// BroadcastToUsers sends an event to a specific set of users.
func (h *Hub) BroadcastToUsers(userIDs []string, event Event) {
	if len(userIDs) == 0 {
		return
	}

	start := time.Now()
	event.Seq = h.seq.Add(1)

	data, err := json.Marshal(event)
	if err != nil {
		log.Printf("[ws] failed to marshal broadcast event: %v", err)
		return
	}

	beforeLock := time.Now()
	h.mu.RLock()
	lockWait := time.Since(beforeLock)
	defer h.stalls.dispatched(start, event.Op, lockWait)
	defer h.mu.RUnlock()

	// Look the recipients up rather than walking every connection and filtering. Presence is the
	// caller that made this matter: scoping the audience achieved nothing while delivering it
	// still cost a pass over the whole platform on every idle flip.
	//
	// Deduped because a repeated id would send twice. Callers build their lists from maps today,
	// but that is their invariant, not this function's.
	seen := make(map[string]bool, len(userIDs))
	for _, userID := range userIDs {
		if seen[userID] {
			continue
		}
		seen[userID] = true

		for client := range h.clients[userID] {
			if event.Op == OpGroupCallChanged && (!client.groupCalls || client.authRevoked) {
				continue
			}
			if (event.Op == OpGroupDMSync || event.Op == OpGroupDMChanged) && (!client.groupDMs || client.authRevoked) {
				continue
			}
			if !client.enqueueFrame(data, event.Op) {
				go func(c *Client) { h.unregister <- c }(client)
			}
		}
	}
}

// BroadcastToAllExcept sends an event to everyone except the specified user.
func (h *Hub) BroadcastToAllExcept(excludeUserID string, event Event) {
	start := time.Now()
	event.Seq = h.seq.Add(1)

	data, err := json.Marshal(event)
	if err != nil {
		log.Printf("[ws] failed to marshal broadcast event: %v", err)
		return
	}

	beforeLock := time.Now()
	h.mu.RLock()
	lockWait := time.Since(beforeLock)
	defer h.stalls.dispatched(start, event.Op, lockWait)
	defer h.mu.RUnlock()

	for userID, clients := range h.clients {
		if userID == excludeUserID {
			continue
		}
		for client := range clients {
			if !client.enqueueFrame(data, event.Op) {
				go func(c *Client) { h.unregister <- c }(client)
			}
		}
	}
}

// BroadcastToUserApp sends to every socket of one app of the user, a stale one included; an empty app
// is every socket of the user.
func (h *Hub) BroadcastToUserApp(userID, app string, event Event) {
	if app == "" {
		h.BroadcastToUser(userID, event)
		return
	}
	start := time.Now()
	event.Seq = h.seq.Add(1)

	data, err := json.Marshal(event)
	if err != nil {
		log.Printf("[ws] failed to marshal user app event: %v", err)
		return
	}

	beforeLock := time.Now()
	h.mu.RLock()
	lockWait := time.Since(beforeLock)
	defer h.stalls.dispatched(start, event.Op, lockWait)
	defer h.mu.RUnlock()

	for client := range h.clients[userID] {
		if client.instanceID != app {
			continue
		}
		if !client.enqueueFrame(data, event.Op) {
			go func(c *Client) { h.unregister <- c }(client)
		}
	}
}

// BroadcastToUser sends an event to all connections of a specific user.
func (h *Hub) BroadcastToUser(userID string, event Event) {
	start := time.Now()
	event.Seq = h.seq.Add(1)

	data, err := json.Marshal(event)
	if err != nil {
		log.Printf("[ws] failed to marshal user event: %v", err)
		return
	}

	beforeLock := time.Now()
	h.mu.RLock()
	lockWait := time.Since(beforeLock)
	defer h.stalls.dispatched(start, event.Op, lockWait)
	defer h.mu.RUnlock()

	if clients, ok := h.clients[userID]; ok {
		for client := range clients {
			if !client.enqueueFrame(data, event.Op) {
				go func(c *Client) { h.unregister <- c }(client)
			}
		}
	}
}

// IsOnline reports whether the user has ANY live connection.
//
// Used only to decide whether a DM push is worth DEFERRING: with no socket anywhere, nobody
// could read the message, so waiting to see if they did buys nothing — push immediately. This
// is the safe direction. It is NOT the old presence gate ("has a socket → suppress"), which
// swallowed the push for a backgrounded phone that was still holding its WebSocket. This one
// can only make delivery faster, never suppress it.
func (h *Hub) IsOnline(userID string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.clients[userID]) > 0
}

// GetOnlineUserIDs returns all connected user IDs (including invisible).

// Counts reports live sockets and the users behind them. A jump in sockets per user is the
// shape of a reconnect loop, which /health/ready surfaces before it becomes an outage.
func (h *Hub) Counts() (connections, users int) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for _, set := range h.clients {
		connections += len(set)
	}
	return connections, len(h.clients)
}

func (h *Hub) GetOnlineUserIDs() []string {
	h.mu.RLock()
	defer h.mu.RUnlock()

	ids := make([]string, 0, len(h.clients))
	for userID := range h.clients {
		ids = append(ids, userID)
	}
	return ids
}

// GetOnlineUserIDsForServer returns deduplicated user IDs of clients in the given server.
// Used by services to scope permission checks to server members only.
func (h *Hub) GetOnlineUserIDsForServer(serverID string) []string {
	h.mu.RLock()
	defer h.mu.RUnlock()

	clients, ok := h.serverClients[serverID]
	if !ok {
		return nil
	}

	seen := make(map[string]bool, len(clients))
	for client := range clients {
		seen[client.userID] = true
	}
	ids := make([]string, 0, len(seen))
	for uid := range seen {
		ids = append(ids, uid)
	}
	return ids
}

// GetPresenceAudience returns the online users entitled to see a presence change for userID:
// everyone sharing one of their servers, plus their friends and DM partners.
//
// Presence used to go to every connected client on the platform. With many users online that made
// each idle flip an O(all connections) fan-out, and it told people who share nothing with the
// subject when that person is at their desk.
//
// Entirely in memory: server membership comes from the serverClients index, and the friend/DM half
// from the peer list each client loaded at connect. Nothing here touches the database, because
// this runs on every idle flip.
//
// refusalCounter tallies rejected connections for the periodic log.
//
// Counted rather than logged per event: what gets rejected is a churn loop or a connection race,
// so a line per refusal hands the disk to whoever is causing them — and the registration refusal
// happens inside Run, the single goroutine every connect and disconnect passes through, where
// synchronous log I/O would stall the whole hub. Same call the per-connection event limiter made
// in phase 43.
type refusalCounter struct {
	mu         sync.Mutex
	overCap    int // refused before the upgrade, politely
	atRegister int // refused after the handshake, having raced past the early check
	tooFast    int // over the handshake rate limit
	lastFlush  time.Time
}

// refusalFlushInterval bounds how often the tally reaches the log: one line a minute at worst,
// however hard the door is being hammered.
const refusalFlushInterval = time.Minute

// countRefusal records one refusal and emits at most one aggregate line per interval.
//
// The first refusal after a quiet spell flushes immediately — lastFlush starts at the zero time —
// so an operator learns the door started refusing without waiting out an interval.
func (h *Hub) countRefusal(kind *int) {
	h.refusals.mu.Lock()
	*kind++
	overCap, atRegister, tooFast := h.refusals.overCap, h.refusals.atRegister, h.refusals.tooFast
	due := time.Since(h.refusals.lastFlush) >= refusalFlushInterval
	if due {
		h.refusals.lastFlush = time.Now()
		h.refusals.overCap, h.refusals.atRegister, h.refusals.tooFast = 0, 0, 0
	}
	h.refusals.mu.Unlock()

	if due {
		log.Printf("[ws] refused connections in the last interval: %d over the per-user cap, %d of those at registration, %d too fast",
			overCap, atRegister, tooFast)
	}
}

// RefusedOverCap and RefusedTooFast are the handler's two pre-upgrade refusal kinds.
func (h *Hub) RefusedOverCap() { h.countRefusal(&h.refusals.overCap) }
func (h *Hub) RefusedTooFast() { h.countRefusal(&h.refusals.tooFast) }

// SetMaxConnectionsPerUser sets the concurrent-socket cap. 0 disables it, which only an unwired
// hub sees — config.Load rejects a configured 0.
func (h *Hub) SetMaxConnectionsPerUser(n int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.maxConnectionsPerUser = n
}

// AtConnectionLimit reports whether the user is already at the cap.
//
// This is a fast path for the handshake, not the enforcement point. It reads and releases, and the
// count does not rise until `register` is picked up — a whole upgrade and four DB queries later —
// so connects fired faster than a handshake completes all see the same stale number. Its job is to
// refuse the ordinary case cheaply, with a clean 429 and before any DB work. addClient is what
// actually holds the line.
//
// A socket whose peer vanished still counts until ReadPump notices, up to pongWait.
func (h *Hub) AtConnectionLimit(userID string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.maxConnectionsPerUser > 0 && len(h.clients[userID]) >= h.maxConnectionsPerUser
}

// The subject is included — their own clients use the event to sync their status across devices.
func (h *Hub) GetPresenceAudience(userID string) []string {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.presenceAudienceLocked(userID)
}

// presenceAudienceLocked gathers the subject's memberships from their live connections, then
// resolves the audience. Separate from GetPresenceAudience so removeClient can call it while
// already holding the write lock, before it deletes the user.
// MUST be called under h.mu (read or write).
func (h *Hub) presenceAudienceLocked(userID string) []string {
	var serverIDs, peerIDs []string
	for client := range h.clients[userID] {
		serverIDs = append(serverIDs, client.serverIDs...)
		peerIDs = append(peerIDs, client.presencePeerIDs...)
	}
	return h.resolveAudienceLocked(userID, serverIDs, peerIDs)
}

// resolveAudienceLocked takes the memberships explicitly rather than reading them off h.clients,
// because a connection that is still being set up is not in there yet: `register` is a channel
// send picked up asynchronously by Run, so the ready payload is built before addClient has run.
// Deriving the audience from the map at that moment would return only the subject.
// MUST be called under h.mu (read or write).
func (h *Hub) resolveAudienceLocked(userID string, serverIDs, peerIDs []string) []string {
	audience := make(map[string]bool)
	audience[userID] = true

	for _, sid := range serverIDs {
		for peer := range h.serverClients[sid] {
			audience[peer.userID] = true
		}
	}
	for _, peerID := range peerIDs {
		// Only if they are actually connected — an offline friend has nothing to receive.
		if len(h.clients[peerID]) > 0 {
			audience[peerID] = true
		}
	}

	ids := make([]string, 0, len(audience))
	for uid := range audience {
		ids = append(ids, uid)
	}
	return ids
}

// RemovePresencePeer withdraws a friend/DM presence entitlement when the relationship ends.
//
// The counterpart to AddPresencePeer: without it an unfriended or blocked user keeps seeing the
// other's presence until one of them reconnects, because each connection loads its peer list once.
// A shared server still entitles them — only the friend/DM half is dropped here.
func (h *Hub) RemovePresencePeer(userA, userB string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.notePeerInHandshakesLocked(userA, userB, false)

	// A new slice, not the `s[:0]` filter-in-place idiom: the handler keeps a local pointing at the
	// same backing array while it builds the ready payload, and rewriting the array's elements
	// under it is exactly the unsynchronised read this connection path was just fixed for.
	// Appending is safe by comparison — it only writes past the length the handler's local sees.
	drop := func(owner, peer string) {
		for client := range h.clients[owner] {
			kept := make([]string, 0, len(client.presencePeerIDs))
			for _, existing := range client.presencePeerIDs {
				if existing != peer {
					kept = append(kept, existing)
				}
			}
			client.presencePeerIDs = kept
		}
	}
	drop(userA, userB)
	drop(userB, userA)
}

// GetVisibleAudienceFor is the `ready` snapshot counterpart to GetPresenceAudience: the online,
// non-invisible users this one is entitled to see.
//
// It has to be the same set the live events use. Seeding the client from a platform-wide list
// while only scoped events follow would leave people painted online forever — the client would
// never receive the update saying otherwise.
//
// The relationship is symmetric: sharing a server, a friendship or a DM entitles both directions.
// Invisibility is not — an invisible user still receives everyone else's presence, so it is
// filtered here and not in GetPresenceAudience.
func (h *Hub) GetVisibleAudienceFor(userID string, serverIDs, peerIDs []string) []string {
	h.mu.RLock()
	defer h.mu.RUnlock()

	audience := h.resolveAudienceLocked(userID, serverIDs, peerIDs)
	visible := make([]string, 0, len(audience))
	for _, uid := range audience {
		if h.invisibleUsers[uid] {
			continue
		}
		visible = append(visible, uid)
	}
	return visible
}

// AddPresencePeer records a new friendship or DM partnership on both users' live connections.
//
// Without it a relationship formed mid-session would not carry presence until one side reconnected
// — a regression against the platform-wide broadcast this replaced. Called from the services that
// already know: friendship accept and DM channel create.
func (h *Hub) AddPresencePeer(userA, userB string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.notePeerInHandshakesLocked(userA, userB, true)

	// Per connection, not per user: a multi-device user has one Client each, and each carries its
	// own list. Skipping the rest once one already knows would leave the other devices blind.
	add := func(owner, peer string) {
		for client := range h.clients[owner] {
			known := false
			for _, existing := range client.presencePeerIDs {
				if existing == peer {
					known = true
					break
				}
			}
			if !known {
				client.presencePeerIDs = append(client.presencePeerIDs, peer)
			}
		}
	}
	add(userA, userB)
	add(userB, userA)
}

// GetOnlineCountsForServers returns the count of distinct connected users per server, computed
// under a single read lock (batch form of GetOnlineUserIDsForServer for list endpoints).
func (h *Hub) GetOnlineCountsForServers(serverIDs []string) map[string]int {
	h.mu.RLock()
	defer h.mu.RUnlock()

	out := make(map[string]int, len(serverIDs))
	for _, serverID := range serverIDs {
		clients, ok := h.serverClients[serverID]
		if !ok {
			out[serverID] = 0
			continue
		}
		seen := make(map[string]struct{}, len(clients))
		for client := range clients {
			seen[client.userID] = struct{}{}
		}
		out[serverID] = len(seen)
	}
	return out
}

// SetInvisible marks a user as invisible (connected but hidden from online lists).
func (h *Hub) SetInvisible(userID string, invisible bool) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if invisible {
		h.invisibleUsers[userID] = true
	} else {
		delete(h.invisibleUsers, userID)
	}
}

// SetUserInfo caches a changed user profile.
func (h *Hub) SetUserInfo(userID, username, displayName, avatarURL string) {
	h.userMu.Lock()
	defer h.userMu.Unlock()
	h.userInfos[userID] = cachedUserInfo{
		Username:    username,
		DisplayName: displayName,
		AvatarURL:   avatarURL,
		changes:     h.userInfos[userID].changes + 1,
	}
}

// cacheConnectingUser caches the profile a connection read. A change that landed after the read (info.changes was taken
// before it) is newer and stays.
func (h *Hub) cacheConnectingUser(userID string, info cachedUserInfo) {
	h.userMu.Lock()
	defer h.userMu.Unlock()
	if h.userInfos[userID].changes == info.changes {
		h.userInfos[userID] = info
	}
}

func (h *Hub) typingUser(userID string) TypingUser {
	info := h.getUserInfo(userID)
	return TypingUser{UserID: userID, Username: info.Username, DisplayName: info.DisplayName}
}

func (h *Hub) getUserInfo(userID string) cachedUserInfo {
	h.userMu.RLock()
	defer h.userMu.RUnlock()
	return h.userInfos[userID]
}

// OnUserFirstConnect sets the callback for a user's first WS connection.
// Not fired for additional tabs/connections from the same user.
func (h *Hub) OnUserFirstConnect(cb UserConnectionCallback) {
	h.onUserFirstConnect = cb
}

// OnUserFullyDisconnected sets the callback for when a user's last connection closes.
func (h *Hub) OnUserFullyDisconnected(cb UserDisconnectCallback) {
	h.onUserFullyDisconnected = cb
}

// SetAppLogger sets the structured app logger for WS events.
func (h *Hub) SetAppLogger(logger AppLogger) {
	h.appLogger = logger
}

// logEvent is a helper that safely logs via appLogger if set.
func (h *Hub) logEvent(level models.LogLevel, category models.LogCategory, userID *string, message string, metadata map[string]string) {
	if h.appLogger != nil {
		h.appLogger.Log(level, category, userID, nil, message, metadata)
	}
}

// OnPresenceManualUpdate sets the callback for manual presence changes.
func (h *Hub) OnPresenceManualUpdate(cb PresenceManualUpdateCallback) {
	h.onPresenceManualUpdate = cb
}

func (h *Hub) OnVoiceJoin(cb VoiceJoinCallback) {
	h.onVoiceJoin = cb
}

func (h *Hub) OnVoiceLeave(cb VoiceLeaveCallback) {
	h.onVoiceLeave = cb
}

func (h *Hub) OnVoiceStateUpdate(cb VoiceStateUpdateCallback) {
	h.onVoiceStateUpdate = cb
}

func (h *Hub) OnVoiceAdminStateUpdate(cb VoiceAdminStateUpdateCallback) {
	h.onVoiceAdminStateUpdate = cb
}

func (h *Hub) OnVoiceMoveUser(cb VoiceMoveUserCallback) {
	h.onVoiceMoveUser = cb
}

func (h *Hub) OnVoiceDisconnectUser(cb VoiceDisconnectUserCallback) {
	h.onVoiceDisconnectUser = cb
}

func (h *Hub) OnVoiceActivity(cb VoiceActivityCallback) {
	h.onVoiceActivity = cb
}

func (h *Hub) OnP2PCallInitiate(cb P2PCallInitiateCallback) {
	h.onP2PCallInitiate = cb
}

func (h *Hub) OnP2PCallAccept(cb P2PCallAcceptCallback) {
	h.onP2PCallAccept = cb
}

func (h *Hub) OnP2PCallDecline(cb P2PCallDeclineCallback) {
	h.onP2PCallDecline = cb
}

func (h *Hub) OnP2PCallEnd(cb P2PCallEndCallback) {
	h.onP2PCallEnd = cb
}

func (h *Hub) OnP2PCallResume(cb P2PCallResumeCallback) {
	h.onP2PCallResume = cb
}

func (h *Hub) OnP2PCallAdopt(cb P2PCallAdoptCallback) {
	h.onP2PCallAdopt = cb
}

func (h *Hub) OnVoiceTyping(cb ChannelTypingCallback) {
	h.onVoiceTyping = cb
}

func (h *Hub) OnChannelTyping(cb ChannelTypingCallback) {
	h.onChannelTyping = cb
}

func (h *Hub) OnDMTyping(cb DMTypingCallback) {
	h.onDMTyping = cb
}

func (h *Hub) OnScreenShareWatch(cb ScreenShareWatchCallback) {
	h.onScreenShareWatch = cb
}

// DisconnectUser forcefully closes all WS connections for a user (e.g. after ban).
func (h *Hub) DisconnectUser(userID string) {
	h.mu.Lock()
	clients := make([]*Client, 0)
	if userClients, ok := h.clients[userID]; ok {
		for client := range userClients {
			client.authRevoked = true
			clients = append(clients, client)
		}
	}
	h.mu.Unlock()
	if h.onAuthSessionsRevoked != nil {
		h.onAuthSessionsRevoked(userID, func(string) bool { return true })
	}

	for _, client := range clients {
		h.unregister <- client
	}
}

func (h *Hub) RevokeAuthSessions(userID string, authSessionIDs []string) {
	revoked := make(map[string]bool, len(authSessionIDs))
	for _, id := range authSessionIDs {
		revoked[id] = true
	}
	h.revokeConnections(userID, func(sid string) bool { return sid != "" && revoked[sid] })
}

// OnAuthSessionRetag is wired before the hub starts.
func (h *Hub) OnAuthSessionRetag(cb func(userID, from, to string)) {
	h.onAuthSessionRetag = cb
}

func (h *Hub) RetagAuthSession(userID, from, to string) {
	h.mu.Lock()
	for client := range h.clients[userID] {
		if client.authSessionID == from {
			client.authSessionID = to
		}
	}
	h.mu.Unlock()
	// The call registry reads socket logins under its own lock. Never hold the
	// hub lock here. Finish the transfer even if the owner is reconnecting.
	if h.onAuthSessionRetag != nil {
		h.onAuthSessionRetag(userID, from, to)
	}
}

func (h *Hub) RevokeAuthSessionsExcept(userID string, keep ...string) {
	h.revokeConnections(userID, func(sid string) bool { return !slices.Contains(keep, sid) })
}

// OnAuthSessionsRevoked is wired at startup. The predicate applies even to
// sessions with no socket, including calls answered from a notification.
func (h *Hub) OnAuthSessionsRevoked(cb func(string, func(string) bool)) {
	h.onAuthSessionsRevoked = cb
}

// revokeConnections closes the matching connections, after OpSessionRevoked has had time to flush
// (as Shutdown does). Only a connection that names its session is told: an unnamed one (opened with
// a token from before sessions were named, and it stays unnamed for its lifetime) may belong to the
// very device asking, so it is closed silently — its reconnect presents a current token, and a
// revoked one is refused there. The close is deferred, not waited for: the caller is an HTTP request.
func (h *Hub) revokeConnections(userID string, match func(string) bool) {
	// authSessionID is guarded by h.mu (RetagAuthSession writes it), so who gets told is decided here.
	h.mu.Lock()
	var targets, told []*Client
	for client := range h.clients[userID] {
		if match(client.authSessionID) {
			client.authRevoked = true
			targets = append(targets, client)
			if client.authSessionID != "" {
				told = append(told, client)
			}
		}
	}
	h.mu.Unlock()
	if h.onAuthSessionsRevoked != nil {
		h.onAuthSessionsRevoked(userID, match)
	}
	if len(targets) == 0 {
		return
	}

	data, err := json.Marshal(Event{Op: OpSessionRevoked})
	if err != nil {
		log.Printf("[ws] failed to marshal session_revoked: %v", err)
	} else {
		for _, c := range told {
			c.trySend(data)
		}
	}
	time.AfterFunc(serverShutdownGrace, func() {
		for _, c := range targets {
			h.unregister <- c
		}
	})
}

// serverShutdownGrace is how long the hub waits after telling clients it is going down, so their
// WritePump flushes that frame before the socket closes. A single buffered frame writes in well
// under a millisecond; the window is generous on purpose and is a small fraction of the shutdown
// budget (srv.Shutdown's 5s, systemd's TimeoutStopSec).
const serverShutdownGrace = 250 * time.Millisecond

// HTTP Shutdown does not wait for hijacked sockets. Count each upgrade
// before releasing mu so even a handshake in flight is covered by the wait.
func (h *Hub) beginUpgrade() bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.draining {
		return false
	}
	h.sockets.Add(1)
	return true
}

// Shutdown stops admission, notifies existing sockets and gives their pumps
// a bounded chance to publish final timings before the diagnostics drain.
func (h *Hub) Shutdown() {
	// Snapshot the clients under the lock, then release it — the grace period below must not hold
	// the hub, or every in-flight ReadPump unregister would block on it.
	h.mu.Lock()
	h.draining = true
	var all []*Client
	for _, clients := range h.clients {
		for client := range clients {
			all = append(all, client)
		}
	}
	h.mu.Unlock()

	// Tell every connection we are going down. Non-blocking: a client whose buffer is already full
	// is lagging and will just reconnect the old way. done is still open here, so each WritePump
	// drains this frame from `send` before there is any close frame to race it.
	if data, err := json.Marshal(Event{Op: OpServerShutdown}); err == nil {
		for _, c := range all {
			c.enqueueFrame(data, OpServerShutdown)
		}
		time.Sleep(serverShutdownGrace)
	}

	h.mu.Lock()
	for _, c := range all {
		c.markClosed()
	}
	h.clients = make(map[string]map[*Client]bool)
	h.serverClients = make(map[string]map[*Client]bool)
	h.mu.Unlock()

	drained := make(chan struct{})
	go func() {
		h.sockets.Wait()
		close(drained)
	}()
	select {
	case <-drained:
	case <-time.After(time.Second):
		log.Println("[ws] socket drain timed out, final timings may be incomplete")
		return
	}
	log.Println("[ws] hub shut down, all connections closed")
}

// ─── Multi-Server Broadcast ───

// BroadcastToServer sends an event to all connected members of a specific server.
// Automatically injects server_id into the event so clients can route to the correct cache.
// Uses serverClients index for O(server_size) lookup instead of scanning all clients.
func (h *Hub) BroadcastToServer(serverID string, event Event) {
	start := time.Now()
	event.Seq = h.seq.Add(1)
	event.ServerID = serverID

	data, err := json.Marshal(event)
	if err != nil {
		log.Printf("[ws] failed to marshal server broadcast event: %v", err)
		return
	}

	beforeLock := time.Now()
	h.mu.RLock()
	lockWait := time.Since(beforeLock)
	defer h.stalls.dispatched(start, event.Op, lockWait)
	defer h.mu.RUnlock()

	for client := range h.serverClients[serverID] {
		if !client.enqueueFrame(data, event.Op) {
			go func(c *Client) { h.unregister <- c }(client)
		}
	}
}

// BroadcastToServerExcept sends to all server members except the specified user.
func (h *Hub) BroadcastToServerExcept(serverID, excludeUserID string, event Event) {
	start := time.Now()
	event.Seq = h.seq.Add(1)
	event.ServerID = serverID

	data, err := json.Marshal(event)
	if err != nil {
		log.Printf("[ws] failed to marshal server broadcast event: %v", err)
		return
	}

	beforeLock := time.Now()
	h.mu.RLock()
	lockWait := time.Since(beforeLock)
	defer h.stalls.dispatched(start, event.Op, lockWait)
	defer h.mu.RUnlock()

	for client := range h.serverClients[serverID] {
		if client.userID == excludeUserID {
			continue
		}
		if !client.enqueueFrame(data, event.Op) {
			go func(c *Client) { h.unregister <- c }(client)
		}
	}
}

// missedChanges is what a connection may have read too early: the servers joined (true) or left (false), and the presence
// peers won or lost, since it began.
type missedChanges struct{ servers, peers map[string]bool }

// beginHandshake is called before a connection reads its servers and peers. It is not registered yet, so what changes
// from here on is kept for it until addClient.
func (h *Hub) beginHandshake(client *Client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.handshakes[client.userID] == nil {
		h.handshakes[client.userID] = make(map[*Client]*missedChanges)
	}
	h.handshakes[client.userID][client] = &missedChanges{servers: make(map[string]bool), peers: make(map[string]bool)}
}

func (h *Hub) noteHandshakesLocked(userID, serverID string, member bool) {
	for _, missed := range h.handshakes[userID] {
		missed.servers[serverID] = member
	}
}

func (h *Hub) notePeerInHandshakesLocked(userA, userB string, entitled bool) {
	for _, missed := range h.handshakes[userA] {
		missed.peers[userB] = entitled
	}
	for _, missed := range h.handshakes[userB] {
		missed.peers[userA] = entitled
	}
}

// endHandshakeLocked brings what the connection read up to date with what changed since.
func (h *Hub) endHandshakeLocked(client *Client) {
	missed := h.handshakes[client.userID][client]
	delete(h.handshakes[client.userID], client)
	if len(h.handshakes[client.userID]) == 0 {
		delete(h.handshakes, client.userID)
	}
	if missed == nil {
		return
	}
	client.serverIDs = upToDate(client.serverIDs, missed.servers)
	client.presencePeerIDs = upToDate(client.presencePeerIDs, missed.peers)
}

// upToDate returns ids with changed applied: true puts one in, false takes it out. The list read is left as it was, the
// handler still holds it.
func upToDate(ids []string, changed map[string]bool) []string {
	if len(changed) == 0 {
		return ids
	}
	current := make([]string, 0, len(ids)+len(changed))
	for _, id := range ids {
		if _, known := changed[id]; !known {
			current = append(current, id)
		}
	}
	for id, in := range changed {
		if in {
			current = append(current, id)
		}
	}
	return current
}

// AddClientServerID adds a server ID to all connections of a user (on server join).
func (h *Hub) AddClientServerID(userID, serverID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.noteHandshakesLocked(userID, serverID, true)

	if clients, ok := h.clients[userID]; ok {
		for client := range clients {
			if !clientHasServer(client, serverID) {
				client.serverIDs = append(client.serverIDs, serverID)
				h.addClientToServerIndex(client, serverID)
			}
		}
	}
}

// RemoveClientServerID removes a server ID from all connections of a user (on leave/kick).
func (h *Hub) RemoveClientServerID(userID, serverID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.noteHandshakesLocked(userID, serverID, false)

	if clients, ok := h.clients[userID]; ok {
		for client := range clients {
			for i, id := range client.serverIDs {
				if id == serverID {
					client.serverIDs = append(client.serverIDs[:i], client.serverIDs[i+1:]...)
					h.removeClientFromServerIndex(client, serverID)
					break
				}
			}
		}
	}
}

// SetClientServerIDs sets all server IDs for a client (at WS connect, from DB).
// Removes the client from any previously-indexed servers and re-indexes for the new set.
func (h *Hub) SetClientServerIDs(client *Client, serverIDs []string) {
	h.mu.Lock()
	defer h.mu.Unlock()

	for _, sid := range client.serverIDs {
		h.removeClientFromServerIndex(client, sid)
	}
	client.serverIDs = serverIDs
	for _, sid := range serverIDs {
		h.addClientToServerIndex(client, sid)
	}
}

// clientHasServer checks if a client is a member of the given server.
// O(n) where n = number of servers per user (typically 3-10).
func clientHasServer(client *Client, serverID string) bool {
	for _, id := range client.serverIDs {
		if id == serverID {
			return true
		}
	}
	return false
}

// OnSessionDisconnect sets the callback fired on every connection close.
func (h *Hub) OnSessionDisconnect(cb SessionDisconnectCallback) {
	h.onSessionDisconnect = cb
}

// CallAuthSession snapshots the signed login bound to the acting socket.
func (h *Hub) CallAuthSession(userID, socketID string) string {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for c := range h.clients[userID] {
		if c.sessionID == socketID && !c.authRevoked {
			return c.authSessionID
		}
	}
	return ""
}

// CallSocket resolves the app and device behind one live connection of the user's login. It never
// trusts an app id sent in a request.
func (h *Hub) CallSocket(userID, socketID, authSessionID string) (app, device string) {
	if socketID == "" || authSessionID == "" {
		return "", ""
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	for c := range h.clients[userID] {
		if c.sessionID == socketID && c.authSessionID == authSessionID && !c.authRevoked {
			return c.instanceID, c.deviceID
		}
	}
	return "", ""
}

// SendToSocket targets one connection. Ephemeral call sounds must not be
// replayed to other devices or a replacement connection after a disconnect.
func (h *Hub) SendToSocket(userID, socketID string, event Event) {
	if socketID == "" {
		return
	}
	start := time.Now()
	event.Seq = h.seq.Add(1)
	data, err := json.Marshal(event)
	if err != nil {
		log.Printf("[ws] failed to marshal socket event: %v", err)
		return
	}
	beforeLock := time.Now()
	h.mu.RLock()
	lockWait := time.Since(beforeLock)
	defer h.stalls.dispatched(start, event.Op, lockWait)
	defer h.mu.RUnlock()
	for c := range h.clients[userID] {
		if c.sessionID == socketID {
			if !c.enqueueFrame(data, event.Op) {
				go func() { h.unregister <- c }()
			}
			return
		}
	}
}

// GroupCallSocket resolves the app from the live connection rather than trusting
// an app ID sent in a REST request. An empty socket probes client support only.
func (h *Hub) GroupCallSocket(user, socket, sid string) (app, device string) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for c := range h.clients[user] {
		if c.groupCalls && !c.authRevoked && c.authSessionID != "" && (socket == "" || (c.sessionID == socket && c.authSessionID == sid)) {
			return c.instanceID, c.deviceID
		}
	}
	return "", ""
}
