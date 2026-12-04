package ws

import "testing"

// After a reconnect the app re-registers voice on its new connection while the hub may still hold
// its previous one (the server notices a dead socket only later). In April 2026 the join was answered
// with voice_replaced to every other connection of the user; the stale one was the same app, and the
// app cut its own call. Neither connection may be sent anything that ends voice.
func TestVoiceJoin_ReregisterOnANewConnectionEndsNothing(t *testing.T) {
	h := newHub()
	var joined []string
	h.onVoiceJoin = func(_, _, _, _, channelID string, _, _ bool) bool {
		joined = append(joined, channelID)
		return false
	}
	stale := join(h, "u1", nil, nil)
	fresh := join(h, "u1", nil, nil)
	stale.hub, fresh.hub = h, h
	stale.instanceID, fresh.instanceID = "app-1", "app-1"

	fresh.handleVoiceJoin(Event{Op: OpVoiceJoin, Data: VoiceJoinData{ChannelID: "vc"}})

	if len(joined) != 1 || joined[0] != "vc" {
		t.Fatalf("voice join reached the service as %v, want [vc]", joined)
	}
	if ops := received(stale); len(ops) != 0 {
		t.Fatalf("the app's previous connection was sent %v", ops)
	}
	if ops := received(fresh); len(ops) != 0 {
		t.Fatalf("the re-registering connection was sent %v", ops)
	}
}
