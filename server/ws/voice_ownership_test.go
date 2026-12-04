package ws

import "testing"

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
	c.hub, c.instanceID = h, "phone"

	c.handleVoiceJoin(Event{Op: OpVoiceJoin, Data: VoiceJoinData{ChannelID: "vc", IsMuted: true, Intent: VoiceIntentReassert}})

	if got.UserID != "u1" || got.App != "phone" || got.Intent != VoiceIntentReassert || got.ChannelID != "vc" || !got.IsMuted {
		t.Fatalf("the service saw %+v", got)
	}
}

func TestVoiceLeave_SaysWhichAppAndCall(t *testing.T) {
	cases := []struct {
		name        string
		data        any
		wantChannel string
		wantLeave   string
	}{
		{"a leave naming its call", VoiceLeaveData{ChannelID: "vc", LeaveID: "l1"}, "vc", "l1"},
		{"a client before ownership, empty payload", map[string]any{}, "", ""},
		{"a client before ownership, no payload", nil, "", ""},
	}
	for _, tc := range cases {
		h := newHub()
		var calls [][4]string
		h.onVoiceLeave = func(userID, app, channelID, leaveID string) {
			calls = append(calls, [4]string{userID, app, channelID, leaveID})
		}
		c := join(h, "u1", nil, nil)
		c.hub, c.instanceID = h, "phone"

		c.handleVoiceLeave(Event{Op: OpVoiceLeave, Data: tc.data})

		if len(calls) != 1 || calls[0] != [4]string{"u1", "phone", tc.wantChannel, tc.wantLeave} {
			t.Errorf("%s: the service saw %v", tc.name, calls)
		}
	}
}

func TestVoiceStateUpdate_SaysWhichAppSentIt(t *testing.T) {
	h := newHub()
	var app string
	h.onVoiceStateUpdate = func(_, a string, _, _, _ *bool, _ *string) { app = a }
	c := join(h, "u1", nil, nil)
	c.hub, c.instanceID = h, "phone"
	on := true

	c.handleVoiceStateUpdate(Event{Op: OpVoiceStateUpdateReq, Data: VoiceStateUpdateRequestData{IsMuted: &on}})

	if app != "phone" {
		t.Fatalf("the service saw app %q, want phone", app)
	}
}
