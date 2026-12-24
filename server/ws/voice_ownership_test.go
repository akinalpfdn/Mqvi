package ws

import (
	"net/url"
	"strings"
	"testing"
)

// A call belongs to a running app (instance_id), not to a socket or a user. The hub sends a call's
// signals to that app's sockets only — a stale one included, since it is the same app — and every
// voice message the service sees says which app sent it.

func TestBroadcastToUserApp_ReachesEverySocketOfThatAppOnly(t *testing.T) {
	h := newHub()
	phoneStale := join(h, "u1", nil, nil)
	phone := join(h, "u1", nil, nil)
	pc := join(h, "u1", nil, nil)
	phoneStale.instanceID, phone.instanceID, pc.instanceID = "phone", "phone", "pc"

	h.BroadcastToUserApp("u1", "phone", Event{Op: OpVoiceReplaced})

	for name, c := range map[string]*Client{"phone": phone, "phone's stale socket": phoneStale} {
		if ops := received(c); len(ops) != 1 || ops[0] != OpVoiceReplaced {
			t.Errorf("%s got %v, want [%s]", name, ops, OpVoiceReplaced)
		}
	}
	if ops := received(pc); len(ops) != 0 {
		t.Errorf("another app of the user got %v", ops)
	}
}

func TestBroadcastToUserApp_NoAppReachesEverySocket(t *testing.T) {
	h := newHub()
	a := join(h, "u1", nil, nil)
	b := join(h, "u1", nil, nil)
	a.instanceID = "phone"

	h.BroadcastToUserApp("u1", "", Event{Op: OpVoiceForceMove})

	if len(received(a)) != 1 || len(received(b)) != 1 {
		t.Fatal("a send for no app did not reach every socket of the user")
	}
}

func TestVoiceJoin_SaysWhichAppSentItAndWhy(t *testing.T) {
	h := newHub()
	var got VoiceJoin
	h.onVoiceJoin = func(j VoiceJoin) bool { got = j; return false }
	c := join(h, "u1", nil, nil)
	c.hub, c.instanceID, c.voiceApp = h, "phone", "phone"

	c.handleVoiceJoin(Event{Op: OpVoiceJoin, Data: map[string]any{
		"channel_id": "vc", "is_muted": true, "intent": VoiceIntentReassert, "join_id": "j1", "activity_age_ms": 0, "activity_key": "test",
	}})

	if got.UserID != "u1" || got.App != "phone" || got.Intent != VoiceIntentReassert || got.ChannelID != "vc" || !got.IsMuted ||
		got.ActivityKey != "test" || got.JoinID != "j1" || got.ActivityAgeMS == nil || *got.ActivityAgeMS != 0 {
		t.Fatalf("the service saw %+v", got)
	}
}

func TestVoiceActivity_UsesTheSocketsVoiceOwner(t *testing.T) {
	h := newHub()
	var user, app string
	h.OnVoiceActivity(func(u, a string) { user, app = u, a })
	c := join(h, "u1", nil, nil)
	c.hub, c.voiceApp = h, "phone"
	c.handleVoiceActivity()
	if user != "u1" || app != "phone" {
		t.Fatalf("activity reported by %q on %q", user, app)
	}
}

func TestVoiceLeave_SaysWhichAppAndCall(t *testing.T) {
	cases := []struct {
		name        string
		data        any
		wantChannel string
		wantLeave   string
		wantJoin    string
		wantReason  string
	}{
		{"a leave naming its call", VoiceLeaveData{ChannelID: "vc", LeaveID: "l1", JoinID: "j1", Reason: "hang_up"}, "vc", "l1", "j1", "hang_up"},
		{"a client before ownership, empty payload", map[string]any{}, "", "", "", ""},
		{"a client before ownership, no payload", nil, "", "", "", ""},
	}
	for _, tc := range cases {
		h := newHub()
		var calls []VoiceLeave
		h.onVoiceLeave = func(leave VoiceLeave) { calls = append(calls, leave) }
		c := join(h, "u1", nil, nil)
		c.hub, c.instanceID, c.voiceApp = h, "phone", "phone"

		c.handleVoiceLeave(Event{Op: OpVoiceLeave, Data: tc.data})

		want := VoiceLeave{UserID: "u1", App: "phone", ChannelID: tc.wantChannel, LeaveID: tc.wantLeave, JoinID: tc.wantJoin, Reason: tc.wantReason}
		if len(calls) != 1 || calls[0] != want {
			t.Errorf("%s: the service saw %v", tc.name, calls)
		}
	}
}

func TestVoiceStateUpdate_SaysWhichAppSentIt(t *testing.T) {
	h := newHub()
	var app string
	h.onVoiceStateUpdate = func(_, a string, _ VoiceStateUpdateRequestData) { app = a }
	c := join(h, "u1", nil, nil)
	c.hub, c.instanceID, c.voiceApp = h, "phone", "phone"
	on := true

	c.handleVoiceStateUpdate(Event{Op: OpVoiceStateUpdateReq, Data: VoiceStateUpdateRequestData{IsMuted: &on}})

	if app != "phone" {
		t.Fatalf("the service saw app %q, want phone", app)
	}
}

// A client released before voice ownership sends an instance_id too, new on every page load. Its voice
// messages must name no app: bound to the page that joined, its call ignored the reloaded page's mute
// and leave, and the move and kick signals went to a page that was gone.
func TestVoiceMessages_FromAClientThatBindsNoCall_NameNoApp(t *testing.T) {
	h := newHub()
	var joinApp, leaveApp, updateApp = "-", "-", "-"
	h.onVoiceJoin = func(j VoiceJoin) bool { joinApp = j.App; return false }
	h.onVoiceLeave = func(leave VoiceLeave) { leaveApp = leave.App }
	h.onVoiceStateUpdate = func(_, app string, _ VoiceStateUpdateRequestData) { updateApp = app }
	c := join(h, "u1", nil, nil)
	c.hub, c.instanceID = h, "page-2"
	on := true

	c.handleVoiceJoin(Event{Op: OpVoiceJoin, Data: VoiceJoinData{ChannelID: "vc"}})
	c.handleVoiceStateUpdate(Event{Op: OpVoiceStateUpdateReq, Data: VoiceStateUpdateRequestData{IsMuted: &on}})
	c.handleVoiceLeave(Event{Op: OpVoiceLeave})

	if joinApp != "" || updateApp != "" || leaveApp != "" {
		t.Fatalf("the service saw apps join=%q update=%q leave=%q, want none", joinApp, updateApp, leaveApp)
	}
}

func TestVoiceAppFor_IsTheInstanceOnlyWhenTheClientBindsCalls(t *testing.T) {
	cases := []struct {
		name  string
		query string
		want  string
	}{
		{"a client that binds calls to apps", "instance_id=page-1&voice_ownership=1", "page-1"},
		{"a client released before ownership", "instance_id=page-1", ""},
		{"no instance at all", "voice_ownership=1", ""},
	}
	for _, tc := range cases {
		q, err := url.ParseQuery(tc.query)
		if err != nil {
			t.Fatal(err)
		}
		if got := voiceAppFor(q, q.Get("instance_id")); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}

// The service keeps leave ids for a while; an unbounded one would let a client grow that memory.
func TestVoiceLeave_WithAnOverlongID_IsDropped(t *testing.T) {
	h := newHub()
	calls := 0
	h.onVoiceLeave = func(VoiceLeave) { calls++ }
	c := join(h, "u1", nil, nil)
	c.hub, c.instanceID, c.voiceApp = h, "phone", "phone"

	c.handleVoiceLeave(Event{Op: OpVoiceLeave, Data: VoiceLeaveData{ChannelID: "vc", LeaveID: strings.Repeat("x", 65)}})
	c.handleVoiceLeave(Event{Op: OpVoiceLeave, Data: VoiceLeaveData{ChannelID: "vc", JoinID: strings.Repeat("x", 65)}})
	c.handleVoiceLeave(Event{Op: OpVoiceLeave, Data: VoiceLeaveData{ChannelID: "vc", LeaveID: strings.Repeat("x", 64), JoinID: strings.Repeat("x", 64)}})

	if calls != 1 {
		t.Fatalf("the service saw %d leaves, want only the one with 64-character ids", calls)
	}
}

func TestVoiceJoin_WithAnOverlongJoinID_IsDropped(t *testing.T) {
	h := newHub()
	calls := 0
	h.onVoiceJoin = func(VoiceJoin) bool { calls++; return false }
	c := join(h, "u1", nil, nil)
	c.hub, c.instanceID, c.voiceApp = h, "phone", "phone"

	c.handleVoiceJoin(Event{Op: OpVoiceJoin, Data: VoiceJoinData{ChannelID: "vc", JoinID: strings.Repeat("x", 65)}})
	c.handleVoiceJoin(Event{Op: OpVoiceJoin, Data: VoiceJoinData{ChannelID: "vc", JoinID: strings.Repeat("x", 64)}})

	if calls != 1 {
		t.Fatalf("the service saw %d joins, want only the one with a 64-character id", calls)
	}
}
