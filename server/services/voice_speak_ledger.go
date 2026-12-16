package services

import (
	"sync"
	"time"

	"github.com/akinalp/mqvi/models"
)

// speakLedger is what the voice service knows of members' media permissions without reading the database: the value
// of the last fresh permission read per member and channel, valid while no permission change that could
// alter it was enforced since. A connection's publish grant is checked against it on every LiveKit join
// webhook and every reconciliation sweep, so a connection made on an older token is corrected.
//
// Permission changes reach voice only through the Enforce* entry points (voice_permission_enforce.go);
// each bumps the counter of its scope: a channel override the channel's, a role the server's, a member's
// roles the user's. A value is stamped with the counters read before its permission read, so a change
// enforced after that read makes it stale, whatever the read returned (an old row, a cached value).
type speakLedger struct {
	mu       sync.Mutex
	servers  map[string]uint64
	channels map[string]uint64
	users    map[string]uint64
	speaks   map[speakKey]speakEntry
}

// permissionStamp is the counters of the scopes a member's permission in a channel depends on.
type permissionStamp struct{ server, channel, user uint64 }

type speakKey struct{ userID, channelID string }

type speakEntry struct {
	serverID string
	perms    models.Permission
	stamp    permissionStamp
}

func newSpeakLedger() *speakLedger {
	return &speakLedger{
		servers:  map[string]uint64{},
		channels: map[string]uint64{},
		users:    map[string]uint64{},
		speaks:   map[speakKey]speakEntry{},
	}
}

func (l *speakLedger) bumpServer(serverID string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.servers[serverID]++
}

func (l *speakLedger) bumpChannel(channelID string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.channels[channelID]++
}

func (l *speakLedger) bumpUser(userID string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.users[userID]++
}

// stamp is read before a permission read whose result is recorded or compared later.
func (l *speakLedger) stamp(serverID, channelID, userID string) permissionStamp {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.stampLocked(serverID, channelID, userID)
}

func (l *speakLedger) stampLocked(serverID, channelID, userID string) permissionStamp {
	return permissionStamp{server: l.servers[serverID], channel: l.channels[channelID], user: l.users[userID]}
}

// current reports whether no permission change was enforced in the scopes of stamp since it was read.
func (l *speakLedger) current(serverID, channelID, userID string, stamp permissionStamp) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.stampLocked(serverID, channelID, userID) == stamp
}

// record keeps a fresh read of userID's permissions in channelID, stamped as read before it. A read a change
// has overtaken is not kept: it would replace a newer read with one that no longer counts.
func (l *speakLedger) record(serverID, channelID, userID string, perms models.Permission, stamp permissionStamp) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.stampLocked(serverID, channelID, userID) != stamp {
		return
	}
	l.speaks[speakKey{userID, channelID}] = speakEntry{serverID: serverID, perms: perms, stamp: stamp}
}

// speak is userID's permissions in channelID, if a read of it is still valid.
func (l *speakLedger) speak(serverID, channelID, userID string) (models.Permission, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	e, ok := l.speaks[speakKey{userID, channelID}]
	if !ok || e.serverID != serverID || e.stamp != l.stampLocked(serverID, channelID, userID) {
		return 0, false
	}
	return e.perms, true
}

// prune drops the values no longer asked for: keep reports whether a member's value in a channel still
// is (in voice there, or a token for it pending). Called by the sweep, never under the ledger's lock.
func (l *speakLedger) prune(keep func(userID, channelID string) bool) {
	l.mu.Lock()
	keys := make([]speakKey, 0, len(l.speaks))
	for k := range l.speaks {
		keys = append(keys, k)
	}
	l.mu.Unlock()
	var drop []speakKey
	for _, k := range keys {
		if !keep(k.userID, k.channelID) {
			drop = append(drop, k)
		}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, k := range drop {
		delete(l.speaks, k)
	}
}

// webhookWatch tells whether LiveKit's join webhooks arrive from each instance: an instance without the
// webhook configured, or one whose deliveries are dropped, leaves connection checks to the sweep alone,
// and that is logged rather than left silent.
type webhookWatch struct {
	mu sync.Mutex
	// instanceID -> the creation time (LiveKit's clock, unix seconds) of the newest join webhook seen.
	latest map[string]int64
	// instanceID -> the newest join (LiveKit's clock) seen in the first sweep after start: earlier joins
	// sent their webhooks to the previous process.
	baseline map[string]int64
	// instanceID -> when the missing webhooks were last logged.
	reported map[string]time.Time
}

func newWebhookWatch() *webhookWatch {
	return &webhookWatch{latest: map[string]int64{}, baseline: map[string]int64{}, reported: map[string]time.Time{}}
}

func (w *webhookWatch) seen(instanceID string, createdAt int64) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if createdAt > w.latest[instanceID] {
		w.latest[instanceID] = createdAt
	}
}

const (
	// webhookJoinSlack is how far a join's webhook creation time may trail its participant's join time.
	webhookJoinSlack = 5
	// webhookDeliveryGrace is how old a join must be (this process's clock) before its webhook is
	// counted missing: delivery delay and retries, and clock skew between the hosts.
	webhookDeliveryGrace = 3 * time.Minute
	// webhookReportEvery spaces the logs of one instance's missing webhooks.
	webhookReportEvery = 30 * time.Minute
)

// check is told, once per sweep, the newest join listed on instanceID and the newest one at least
// webhookDeliveryGrace old (LiveKit's clock, unix seconds; 0 when none). True when that older join is
// newer than every join webhook seen and than the first sweep's joins, at most once per
// webhookReportEvery: its webhook should have arrived and did not.
func (w *webhookWatch) check(instanceID string, newest, newestAged int64, now time.Time) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	base, ok := w.baseline[instanceID]
	if !ok {
		w.baseline[instanceID] = newest
		return false
	}
	if newestAged == 0 || newestAged <= base || newestAged <= w.latest[instanceID]+webhookJoinSlack ||
		now.Sub(w.reported[instanceID]) < webhookReportEvery {
		return false
	}
	w.reported[instanceID] = now
	return true
}
