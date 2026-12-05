package services

import (
	"context"
	"testing"

	"github.com/akinalp/mqvi/ws"
)

// The client joins the room a force move names on the server the event says. Without it the client
// guessed the server on screen: a user browsing another server was recorded in the wrong one, and a
// later drop asked that server whether to rejoin, found nothing and dropped them.
func forceMoveServer(t *testing.T, h *audienceHarness, userID string) string {
	t.Helper()
	return forceMoveData(t, h, userID).ServerID
}

func forceMoveData(t *testing.T, h *audienceHarness, userID string) ws.VoiceForceMoveData {
	t.Helper()
	for _, e := range h.log.to(userID) {
		if e.Op == ws.OpVoiceForceMove {
			return e.Data.(ws.VoiceForceMoveData)
		}
	}
	t.Fatalf("%s got no force move", userID)
	return ws.VoiceForceMoveData{}
}

func TestForceMove_NamesTheServerOfTheTargetChannel(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("wanderer", openCh)
	h.log.reset()

	if err := h.svc.MoveUser(context.Background(), "admin", "wanderer", hiddenCh); err != nil {
		t.Fatal(err)
	}

	if got := forceMoveServer(t, h, "wanderer"); got != audServer {
		t.Fatalf("force move names server %q, want %q", got, audServer)
	}
}

func TestForceMove_ASelfMoveToAnotherServerNamesThatServer(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("insider", openCh)
	h.log.reset()

	if err := h.svc.MoveUser(context.Background(), "insider", "insider", otherCh); err != nil {
		t.Fatal(err)
	}

	if got := forceMoveServer(t, h, "insider"); got != otherSrv {
		t.Fatalf("force move names server %q, want %q", got, otherSrv)
	}
}

// The voice tab is titled from the event: the client knows only the channels of the server on
// screen, so a move to another server opened a tab with no name.
func TestForceMove_NamesTheTargetChannel(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("insider", openCh)
	h.log.reset()

	if err := h.svc.MoveUser(context.Background(), "insider", "insider", otherCh); err != nil {
		t.Fatal(err)
	}

	if got := forceMoveData(t, h, "insider").ChannelName; got != otherCh {
		t.Fatalf("force move names channel %q, want %q", got, otherCh)
	}
}

// The client ends its share when it is moved, and its join in the target re-asserts a state the move
// already wrote. A share carried over stayed "live" there with no track: viewers saw nothing, it held
// a share slot, and a streamer is never AFK-kicked.
func TestForceMove_EndsTheMoversShare(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("insider", openCh)
	h.join("member", openCh)
	yes := true
	if err := updateWithoutApp(h.svc, "insider", nil, nil, &yes, nil); err != nil {
		t.Fatal(err)
	}
	h.svc.WatchScreenShare("member", "insider", true)
	h.log.reset()

	if err := h.svc.MoveUser(context.Background(), "admin", "insider", hiddenCh); err != nil {
		t.Fatal(err)
	}
	h.join("insider", hiddenCh) // the client's re-assert after the move

	h.svc.mu.RLock()
	streaming := h.svc.states["insider"].IsStreaming
	h.svc.mu.RUnlock()
	if streaming {
		t.Fatal("moved streamer is still marked streaming")
	}
	if n := h.svc.GetScreenShareViewerCount("insider"); n != 0 {
		t.Fatalf("moved streamer keeps %d viewers", n)
	}
	for _, e := range h.log.to("admin") {
		if d, ok := e.Data.(ws.VoiceStateUpdateBroadcast); ok && d.Action == "join" && d.ChannelID == hiddenCh && d.IsStreaming {
			t.Fatal("the move announced the streamer as still sharing in the target")
		}
	}
	requireViewerLeave(t, h.log.to("member"), "insider", "")
}

func TestForceMove_DropsTheMoverFromSharesTheyWatched(t *testing.T) {
	h := newAudienceHarness(t)
	h.join("insider", openCh)
	h.join("member", openCh)
	yes := true
	if err := updateWithoutApp(h.svc, "insider", nil, nil, &yes, nil); err != nil {
		t.Fatal(err)
	}
	h.svc.WatchScreenShare("member", "insider", true)
	h.log.reset()

	if err := h.svc.MoveUser(context.Background(), "admin", "member", hiddenCh); err != nil {
		t.Fatal(err)
	}

	if n := h.svc.GetScreenShareViewerCount("insider"); n != 0 {
		t.Fatalf("streamer still counts %d viewers after the viewer was moved out", n)
	}
	requireViewerLeave(t, h.log.to("insider"), "insider", "member")
}

func requireViewerLeave(t *testing.T, events []ws.Event, streamerID, viewerID string) {
	t.Helper()
	for _, e := range events {
		if d, ok := e.Data.(ws.ScreenShareViewerUpdateData); ok && d.StreamerUserID == streamerID && d.ViewerUserID == viewerID && d.Action == "leave" {
			return
		}
	}
	t.Fatalf("no viewer leave for streamer %s, viewer %q; got %s", streamerID, viewerID, opsOf(events))
}
