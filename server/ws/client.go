package ws

import (
	"encoding/json"
	"log"
	"net"
	"sync"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/gorilla/websocket"
)

const (
	writeWait      = 10 * time.Second
	pongWait       = 90 * time.Second // 3 missed heartbeats (30s × 3)
	maxMessageSize = 32768            // 32KB — includes E2EE base64 overhead
	sendBufferSize = 256

	// eventQueueSize buffers inbound events for the per-connection ordered worker
	// (eventPump). Sized like sendBufferSize and well above the inbound rate-limit
	// burst (eventBurst), so under legitimate load it never fills; a
	// full queue means the worker is wedged (a stuck handler) and the connection is
	// dropped rather than blocking ReadPump.
	eventQueueSize = 256

	// Inbound per-connection rate limits. Every non-heartbeat frame is queued to the
	// connection's worker (eventPump), which does DB/broadcast work, so an unthrottled
	// socket is a DB-amplification DoS. Limits are far above legitimate use (a human
	// can't type/toggle 10×/sec), so they only bite floods. Heartbeat is exempt
	// (throttling it would force disconnects).
	eventBurst        = 20 // typing, presence, voice-state, calls: burst
	eventRefillPerSec = 10 // ...sustained
)

// Timestamps stay outside the wire events and broadcast payloads.
type queuedEvent struct {
	event Event
	at    time.Time
}

type queuedFrame struct {
	data []byte
	at   time.Time
	op   string
}

// Client represents a single WebSocket connection.
// Each connection runs three goroutines: ReadPump (read), WritePump (write), and
// eventPump (ordered inbound event handling).
type Client struct {
	hub            *Hub
	conn           *websocket.Conn
	userID         string
	send           chan queuedFrame
	probe          transportProbe
	delivery       deliveryProbe
	observedWindow uint64     // protected by hub.stalls.mu
	mu             sync.Mutex // protects conn.WriteMessage

	// sessionID identifies this CONNECTION among the user's other ones. A user can be signed in
	// on several devices and events are broadcast to all of them, so anything that must act on
	// exactly ONE device (accepting a call) is tagged with it. Sent to the client in the ready
	// event; immutable after construction.
	sessionID string

	// authSessionID is the signed-in DEVICE session (the JWT `sid`) — not the connection id
	// above. Revoking that session from the devices screen closes every connection carrying it.
	// Empty for tokens issued before sessions were named in them. Guarded by hub.mu: a password
	// change retags it in place.
	authSessionID string
	authRevoked   bool // hub.mu: block call admission during the final socket flush

	// deviceID identifies the INSTALLATION behind this connection, and is the same id the
	// device's push token is registered under. It is what lets the server skip the device that
	// just answered a call when it tells the rest to stop ringing — without it the cancel push
	// goes to every device, and each platform needs a local hack to work out whether it was
	// meant for them. Empty for clients that predate it.
	deviceID string

	// instanceID identifies the running APP behind this connection: one per page load, kept
	// across reconnects, different in every tab and window. Only it can tell "the same app came
	// back on a new socket" from "another tab of the same install". Empty for older clients.
	instanceID string

	// voiceApp is instanceID when the client binds its voice call to the app (it says so with
	// voice_ownership=1), empty otherwise. A client released before that sends an instance_id too,
	// new on every page load, and bound by it a reload would leave its call to a page that is gone.
	voiceApp   string
	groupCalls bool
	groupDMs   bool // Immutable capability, never used for authorization.

	// The claim is immutable, but registration is checked at disconnect: VoIP token sync can
	// finish after the handshake. Freezing the verdict there cuts off healthy background calls.
	nativeMedia   bool
	nativeDevices NativeDeviceChecker

	// events is the per-connection inbound queue drained by a single eventPump
	// goroutine. ReadPump enqueues here (except heartbeat, handled inline) so a
	// connection's events are processed strictly in arrival order — a voice_join
	// is fully applied before a following state_update/activity/screen_share event
	// that would otherwise race it and be silently dropped (S6). Never closed
	// (same discipline as send); eventPump exits on done.
	events chan queuedEvent

	// done is closed once (removeClient/Shutdown) to signal WritePump to exit and to
	// guard all sends. The send channel itself is NEVER closed — closing it is what
	// would let a concurrent send (e.g. a heartbeat ack from ReadPump) panic.
	done      chan struct{}
	closeOnce sync.Once

	// Per-connection inbound rate limiter. Heartbeats stay exempt.
	eventLimiter *ratelimit.TokenBucket

	// serverIDs: servers this user belongs to. Populated from DB at connect,
	// updated on join/leave. Used by BroadcastToServer for filtering.
	serverIDs []string

	// presencePeerIDs: friends and DM partners. They are entitled to this user's presence even
	// with no server in common, and the hub cannot derive that from its own indexes. Loaded once
	// at connect rather than queried per presence event — see GetPresenceAudience.
	presencePeerIDs []string

	// prefStatus: user's picked presence loaded from DB at connect time.
	// Seeds the hub's per-user pick when this is the user's first connection.
	prefStatus string

	// status: this connection's automatic activity, "online" or "idle". The user's pick lives on the
	// hub, per user; the two fold into the visible status there. Accessed under Hub.mu.
	status string
}

// ReadPump reads messages from the WebSocket and dispatches events.
// Runs until the connection closes, then unregisters from Hub.
func (c *Client) ReadPump() {
	defer func() {
		c.hub.unregister <- c
		c.conn.Close()
	}()

	c.conn.SetReadLimit(maxMessageSize)
	c.conn.SetPongHandler(c.observePong)

	if err := c.conn.SetReadDeadline(time.Now().Add(pongWait)); err != nil {
		log.Printf("[ws] failed to set read deadline for user %s: %v", c.userID, err)
		return
	}

	for {
		_, rawMessage, err := c.conn.ReadMessage()
		if err != nil {
			if e, ok := err.(net.Error); ok && e.Timeout() {
				stats := &c.hub.stalls
				stats.mu.Lock()
				stats.window.readTimeouts++
				stats.mu.Unlock()
			}
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseNormalClosure) {
				log.Printf("[ws] unexpected close for user %s: %v", c.userID, err)
				c.hub.logEvent(models.LogLevelWarn, models.LogCategoryWS, &c.userID,
					"WebSocket unexpected close", map[string]string{"error": err.Error()})
			}
			return
		}

		var event Event
		if err := json.Unmarshal(rawMessage, &event); err != nil {
			// Malformed frame: drop quietly. No per-frame log — a garbage-frame flood would
			// otherwise amplify into unbounded log/disk I/O (a DoS the rate limiter, which
			// runs post-parse in handleEvent, can't throttle).
			continue
		}

		c.handleEvent(event)
	}
}

// eventHandlers maps WS operation codes to client handler functions run by eventPump.
// Populated once in init() — read-only after startup, no concurrency concern.
// To add a new event type, add a method on *Client and register it here.
//
// OpHeartbeat is intentionally absent: it is handled inline on ReadPump (see
// handleEvent) so the read-deadline reset is never delayed behind queued work.
var eventHandlers map[string]func(c *Client, event Event)

func init() {
	eventHandlers = map[string]func(c *Client, event Event){
		OpTyping:                (*Client).handleTyping,
		OpVoiceTyping:           (*Client).handleTyping,
		OpPresenceUpdate:        (*Client).handlePresenceUpdate,
		OpVoiceJoin:             (*Client).handleVoiceJoin,
		OpVoiceLeave:            (*Client).handleVoiceLeave,
		OpVoiceStateUpdateReq:   (*Client).handleVoiceStateUpdate,
		OpVoiceAdminStateUpdate: (*Client).handleVoiceAdminStateUpdate,
		OpVoiceMoveUser:         (*Client).handleVoiceMoveUser,
		OpVoiceDisconnectUser:   (*Client).handleVoiceDisconnectUser,
		OpScreenShareWatch:      (*Client).handleScreenShareWatch,
		OpVoiceActivity:         func(c *Client, _ Event) { c.handleVoiceActivity() },
		OpDMTypingStart:         (*Client).handleDMTyping,
		OpP2PCallInitiate:       (*Client).handleP2PCallInitiate,
		OpP2PCallAccept:         (*Client).handleP2PCallAccept,
		OpP2PCallDecline:        (*Client).handleP2PCallDecline,
		OpP2PCallEnd:            (*Client).handleP2PCallEnd,
		OpP2PCallResume:         (*Client).handleP2PCallResume,
		OpP2PCallAdopt:          (*Client).handleP2PCallAdopt,
	}
}

// Heartbeats and timing replies stay on ReadPump. Application events are
// rate-limited and handled in order by eventPump, away from the read loop.
func (c *Client) handleEvent(event Event) {
	if event.Op == OpHeartbeat {
		c.handleHeartbeat(event)
		return
	}
	// Only one reply can consume a server-issued sample. Discard everything
	// else here, without logging, queueing or spending an application token.
	if event.Op == opTimingAck {
		c.observeDelivery(event.Data)
		return
	}
	// Rate-limit FIRST — before the unknown-op check — so a flood of unknown/garbage ops is
	// throttled at the source instead of amplifying into unbounded logging that bypasses the
	// limiter (a log/disk DoS). Unknown ops draw from the general bucket (allowEvent default).
	if !c.allowEvent(event.Op) {
		// Over-limit: drop the frame and keep the connection. We deliberately do NOT
		// disconnect (a momentary UI spike shouldn't kill a live call) and do NOT log
		// per drop (that would just move the flood to the log/disk).
		return
	}
	if _, ok := eventHandlers[event.Op]; !ok {
		// Unknown op: drop quietly. No per-frame log (same reason as the over-limit drop).
		return
	}
	if !c.enqueueEvent(event) {
		c.hub.stalls.queueFull(true)
		// Queue full while still open — the worker is wedged on a stuck handler.
		// Drop the connection (mirrors sendEvent's buffer-full behavior) rather than
		// block ReadPump, which would stall heartbeat handling and force disconnects.
		log.Printf("[ws] event queue full for user %s, dropping connection", c.userID)
		c.hub.unregister <- c
	}
}

// enqueueEvent hands an event to the per-connection worker without ever blocking
// ReadPump. Returns false only when the queue is full AND the client is still open
// (caller drops the connection). A client being torn down returns true (no-op) — the
// events channel is never closed, so this can't send on a closed channel.
func (c *Client) enqueueEvent(event Event) bool {
	select {
	case <-c.done:
		return true
	default:
	}
	select {
	case c.events <- queuedEvent{event: event, at: time.Now()}:
		return true
	case <-c.done:
		return true
	default:
		return false
	}
}

// eventPump drains this connection's inbound events one at a time, in arrival order.
// A single worker per connection guarantees a voice_join is fully applied before a
// following state_update/activity/screen_share event (fixes S6's silent drop), while
// keeping each handler's DB/LiveKit work off ReadPump. Cross-connection throughput is
// unchanged — every connection has its own eventPump. Exits when done is closed.
func (c *Client) eventPump() {
	for {
		select {
		case item := <-c.events:
			if handler, ok := eventHandlers[item.event.Op]; ok {
				start := time.Now()
				handler(c, item.event)
				c.hub.stalls.handled(c, item.event.Op, start.Sub(item.at), time.Since(start))
			}
		case <-c.done:
			return
		}
	}
}

// allowEvent limits application and unknown ops. Timing replies never reach it.
func (c *Client) allowEvent(op string) bool {
	switch op {
	case OpHeartbeat:
		return true
	default:
		return c.eventLimiter == nil || c.eventLimiter.Allow()
	}
}

// handleHeartbeat resets the read deadline and acks the client's heartbeat.
func (c *Client) handleHeartbeat(_ Event) {
	if err := c.conn.SetReadDeadline(time.Now().Add(pongWait)); err != nil {
		log.Printf("[ws] failed to set read deadline for user %s: %v", c.userID, err)
		return
	}
	c.sendEvent(Event{Op: OpHeartbeatAck})
}

// handlePresenceUpdate processes a client presence change. An automatic one flips this connection
// between active and idle; a pick sets the user's status on every device. Either way the visible
// status is recomputed and DB persist + broadcast are delegated to the callback.
func (c *Client) handlePresenceUpdate(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}

	var data PresenceData
	if err := json.Unmarshal(dataBytes, &data); err != nil {
		return
	}

	switch data.Status {
	case "online", "idle", "dnd", "offline":
		// valid
	default:
		log.Printf("[ws] invalid presence status from user %s: %s", c.userID, data.Status)
		return
	}

	c.hub.mu.Lock()
	if data.IsAuto {
		if data.Status != "online" && data.Status != "idle" {
			c.hub.mu.Unlock()
			return
		}
		c.status = data.Status
	} else {
		c.hub.setManualStatusLocked(c.userID, data.Status)
		// Picking a status is input on this device.
		c.status = "online"
	}
	aggregate := c.hub.computeAggregateStatusLocked(c.userID)
	manual := c.hub.manualStatusLocked(c.userID)
	c.hub.mu.Unlock()

	if c.hub.onPresenceManualUpdate != nil {
		c.hub.onPresenceManualUpdate(c.userID, aggregate, manual, data.IsAuto)
	}
}

// handleTyping validates channel access and broadcasts a typing indicator
// to the channel's server members only. Uses a callback to avoid Hub
// depending on channel/permission services directly (same pattern as DM typing).
func (c *Client) handleTyping(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}

	var typing TypingData
	if err := json.Unmarshal(dataBytes, &typing); err != nil {
		return
	}

	if typing.ChannelID == "" {
		return
	}

	callback := c.hub.onChannelTyping
	if event.Op == OpVoiceTyping {
		callback = c.hub.onVoiceTyping
	}
	if callback != nil {
		username := c.hub.getUserUsername(c.userID)
		callback(c.userID, username, typing.ChannelID)
	}
}

// handleDMTyping broadcasts a DM typing indicator to the other participant only.
// Uses a callback to avoid Hub depending on DM repo directly.
func (c *Client) handleDMTyping(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}

	var data struct {
		DMChannelID string `json:"dm_channel_id"`
	}
	if err := json.Unmarshal(dataBytes, &data); err != nil {
		return
	}

	if data.DMChannelID == "" {
		return
	}

	if c.hub.onDMTyping != nil {
		username := c.hub.getUserUsername(c.userID)
		c.hub.onDMTyping(c.userID, username, data.DMChannelID)
	}
}

// ─── Voice Event Handlers ───

func (c *Client) handleVoiceJoin(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}

	var data VoiceJoinData
	if err := json.Unmarshal(dataBytes, &data); err != nil {
		return
	}

	if data.ChannelID == "" {
		log.Printf("[ws] voice_join without channel_id from user %s", c.userID)
		return
	}
	// Kept on the call and its end; no honest client sends a longer one.
	if len(data.JoinID) > models.MaxInstanceIDLength || len(data.ActivityKey) > 64 {
		return
	}

	// Never answered with anything for the user's other connections: in April 2026 a voice_replaced
	// sent to all of them reached the same app's stale socket after a reconnect and ended its own
	// call. A takeover is decided by the service, which tells only the app that lost the call — an
	// app, not a connection, so a reconnecting app is never mistaken for another.
	if c.hub.onVoiceJoin != nil {
		info := c.hub.getUserInfo(c.userID)
		var reply func(Event)
		if c.voiceApp == "" {
			reply = c.sendEvent
		}
		if c.hub.onVoiceJoin(VoiceJoin{
			Reply:         reply,
			UserID:        c.userID,
			Username:      info.Username,
			DisplayName:   info.DisplayName,
			AvatarURL:     info.AvatarURL,
			ChannelID:     data.ChannelID,
			IsMuted:       data.IsMuted,
			IsDeafened:    data.IsDeafened,
			App:           c.voiceApp,
			Intent:        data.Intent,
			JoinID:        data.JoinID,
			ActivityAgeMS: data.ActivityAgeMS,
			ActivityKey:   data.ActivityKey,
		}) {
			// This connection only: another device of the same user may be in voice legitimately.
			c.sendEvent(Event{Op: OpVoiceForceDisconnect, Data: VoiceDisconnectData{JoinID: data.JoinID}})
		}
	}
}

func (c *Client) handleVoiceLeave(event Event) {
	if c.hub.onVoiceLeave == nil {
		return
	}
	var data VoiceLeaveData
	// A leave with no payload is a client before ownership: any call of the user's.
	if dataBytes, err := json.Marshal(event.Data); err == nil && event.Data != nil {
		if err := json.Unmarshal(dataBytes, &data); err != nil {
			return
		}
	}
	// Bounded as over HTTP: the service keeps leave ids for a while.
	if len(data.LeaveID) > models.MaxInstanceIDLength || len(data.JoinID) > models.MaxInstanceIDLength {
		return
	}
	c.hub.onVoiceLeave(VoiceLeave{
		UserID:    c.userID,
		App:       c.voiceApp,
		ChannelID: data.ChannelID,
		LeaveID:   data.LeaveID,
		JoinID:    data.JoinID,
		Reason:    data.Reason,
	})
}

func (c *Client) handleVoiceActivity() {
	if c.hub.onVoiceActivity != nil {
		c.hub.onVoiceActivity(c.userID, c.voiceApp)
	}
}

func (c *Client) handleVoiceStateUpdate(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}

	var data VoiceStateUpdateRequestData
	if err := json.Unmarshal(dataBytes, &data); err != nil {
		return
	}

	if c.hub.onVoiceStateUpdate != nil {
		c.hub.onVoiceStateUpdate(c.userID, c.voiceApp, data)
	}
}

func (c *Client) handleVoiceAdminStateUpdate(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}

	var data VoiceAdminStateUpdateData
	if err := json.Unmarshal(dataBytes, &data); err != nil {
		return
	}

	if data.TargetUserID == "" {
		log.Printf("[ws] voice_admin_state_update missing target_user_id from user %s", c.userID)
		return
	}

	if c.hub.onVoiceAdminStateUpdate != nil {
		c.hub.onVoiceAdminStateUpdate(c.userID, data.TargetUserID, data.IsServerMuted, data.IsServerDeafened)
	}
}

func (c *Client) handleVoiceMoveUser(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}

	var data VoiceMoveUserData
	if err := json.Unmarshal(dataBytes, &data); err != nil {
		return
	}

	if data.TargetUserID == "" || data.TargetChannelID == "" {
		log.Printf("[ws] voice_move_user missing fields from user %s", c.userID)
		return
	}

	if c.hub.onVoiceMoveUser != nil {
		c.hub.onVoiceMoveUser(c.userID, data.TargetUserID, data.TargetChannelID)
	}
}

func (c *Client) handleVoiceDisconnectUser(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}

	var data VoiceDisconnectUserData
	if err := json.Unmarshal(dataBytes, &data); err != nil {
		return
	}

	if data.TargetUserID == "" {
		log.Printf("[ws] voice_disconnect_user missing target_user_id from user %s", c.userID)
		return
	}

	if c.hub.onVoiceDisconnectUser != nil {
		c.hub.onVoiceDisconnectUser(c.userID, data.TargetUserID)
	}
}

func (c *Client) handleScreenShareWatch(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}

	var data ScreenShareWatchData
	if err := json.Unmarshal(dataBytes, &data); err != nil {
		return
	}

	if data.StreamerUserID == "" {
		log.Printf("[ws] screen_share_watch missing streamer_user_id from user %s", c.userID)
		return
	}

	if c.hub.onScreenShareWatch != nil {
		c.hub.onScreenShareWatch(c.userID, data.StreamerUserID, data.Watching)
	}
}

// ─── P2P Call Event Handlers ───

func (c *Client) handleP2PCallInitiate(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}

	var data P2PCallInitiateData
	if err := json.Unmarshal(dataBytes, &data); err != nil {
		return
	}

	if data.ReceiverID == "" || data.CallType == "" {
		log.Printf("[ws] p2p_call_initiate missing fields from user %s", c.userID)
		return
	}

	if c.hub.onP2PCallInitiate == nil {
		return
	}
	// Only this connection is told: the user's other devices never saw the attempt.
	if reason := c.hub.onP2PCallInitiate(c.userID, c.sessionID, c.instanceID, c.deviceID, data); reason != "" {
		c.sendEvent(Event{Op: OpP2PCallError, Data: P2PCallErrorData{ReceiverID: data.ReceiverID, Reason: reason}})
	}
}

func (c *Client) handleP2PCallAccept(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}

	var data P2PCallAcceptData
	if err := json.Unmarshal(dataBytes, &data); err != nil {
		return
	}

	if data.CallID == "" {
		log.Printf("[ws] p2p_call_accept missing call_id from user %s", c.userID)
		return
	}

	if c.hub.onP2PCallAccept != nil {
		c.hub.onP2PCallAccept(c.userID, c.sessionID, c.instanceID, c.deviceID, data)
	}
}

func (c *Client) handleP2PCallDecline(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}

	var data P2PCallDeclineData
	if err := json.Unmarshal(dataBytes, &data); err != nil {
		return
	}

	if data.CallID == "" {
		log.Printf("[ws] p2p_call_decline missing call_id from user %s", c.userID)
		return
	}

	if c.hub.onP2PCallDecline != nil {
		c.hub.onP2PCallDecline(c.userID, c.instanceID, c.deviceID, data)
	}
}

// handleP2PCallEnd hangs up. call_id is optional (an old client sends none), but when present
// the server checks it names the call the user is actually in — a late "end" from a sibling
// device or the 30s outgoing timeout would otherwise kill whatever call they started since.
func (c *Client) handleP2PCallEnd(event Event) {
	var data P2PCallEndData
	if event.Data != nil {
		if raw, err := json.Marshal(event.Data); err == nil {
			_ = json.Unmarshal(raw, &data)
		}
	}
	if c.hub.onP2PCallEnd != nil {
		c.hub.onP2PCallEnd(c.userID, endingInstance(c.instanceID, data), c.deviceID, data.CallID)
	}
}

func (c *Client) handleP2PCallAdopt(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}
	var data P2PCallAdoptData
	if err := json.Unmarshal(dataBytes, &data); err != nil || data.CallID == "" || data.InstanceID == "" || len(data.InstanceID) > 64 {
		return
	}
	if c.hub.onP2PCallAdopt != nil {
		c.hub.onP2PCallAdopt(c.userID, c.sessionID, c.instanceID, c.deviceID, data)
	}
}

// endingInstance is the app a hang-up speaks for: this connection's, unless it names the page it
// replaced. Taken on the client's word — see P2PCallEndData.InstanceID for why that is enough.
func endingInstance(connection string, data P2PCallEndData) string {
	if data.InstanceID != "" && len(data.InstanceID) <= 64 {
		return data.InstanceID
	}
	return connection
}

// handleP2PCallResume — this connection replaced the one that was carrying the call.
func (c *Client) handleP2PCallResume(event Event) {
	dataBytes, err := json.Marshal(event.Data)
	if err != nil {
		return
	}
	var data P2PCallResumeData
	if err := json.Unmarshal(dataBytes, &data); err != nil {
		return
	}
	if data.CallID == "" {
		return
	}
	if c.hub.onP2PCallResume != nil {
		c.hub.onP2PCallResume(c.userID, c.sessionID, c.instanceID, data.CallID)
	}
}

// markClosed signals the client is being torn down. Idempotent — safe to call from
// removeClient and Shutdown, and to call twice. Never closes the send channel.
func (c *Client) markClosed() {
	c.closeOnce.Do(func() { close(c.done) })
}

// trySend enqueues data without ever sending on a closed channel (send is never closed).
// Returns false only when the buffer is full and the client is still open — the caller
// should then drop the connection. A client already being torn down returns true (no-op).
func (c *Client) trySend(data []byte) bool {
	return c.enqueueFrame(data, "")
}

func (c *Client) enqueueFrame(data []byte, op string) bool {
	select {
	case <-c.done:
		return true
	default:
	}
	select {
	case c.send <- queuedFrame{data: data, at: time.Now(), op: op}:
		return true
	case <-c.done:
		return true
	default:
		if c.hub != nil {
			c.hub.stalls.queueFull(false)
		}
		return false
	}
}

func (c *Client) sendEvent(event Event) {
	data, err := json.Marshal(event)
	if err != nil {
		log.Printf("[ws] failed to marshal event for user %s: %v", c.userID, err)
		return
	}

	if !c.enqueueFrame(data, event.Op) {
		log.Printf("[ws] send buffer full for user %s, dropping connection", c.userID)
		c.hub.unregister <- c
	}
}

// WritePump writes messages from Hub to the WebSocket connection.
// Runs until teardown or a failed write.
func (c *Client) WritePump() {
	defer c.conn.Close()
	defer c.finishProbe()
	defer c.finishDelivery()

	for {
		select {
		case frame := <-c.send:
			start := time.Now()
			err := c.writeMessage(websocket.TextMessage, c.sampleFrame(frame, start))
			end := time.Now()
			c.hub.stalls.wrote(c, frame.op, start.Sub(frame.at), end.Sub(start), err != nil)
			if err != nil {
				return
			}
			if frame.op == OpHeartbeatAck {
				// A failed control write leaves Gorilla unable to write data too.
				if err := c.probeTransport(time.Now()); err != nil {
					return
				}
			}
		case <-c.done:
			// Hub removed this client — send a close frame and exit.
			c.writeMessage(websocket.CloseMessage, nil)
			return
		}
	}
}

// writeMessage writes to the WebSocket connection under mutex.
// gorilla/websocket does not support concurrent writes.
func (c *Client) writeMessage(messageType int, data []byte) error {
	c.mu.Lock()
	defer c.mu.Unlock()

	if err := c.conn.SetWriteDeadline(time.Now().Add(writeWait)); err != nil {
		return err
	}
	return c.conn.WriteMessage(messageType, data)
}
