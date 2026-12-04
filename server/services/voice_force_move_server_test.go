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
