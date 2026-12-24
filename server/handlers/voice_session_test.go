package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/ws"
)

// An app's own call over HTTP: a leave that must land even when the websocket is half-open, and
// "whose call is this" after a drop. Only the caller's call, always scoped to an app.

type voiceSessionStub struct {
	leaves []ws.VoiceLeave
	selfOf [][3]string
}

func (s *voiceSessionStub) LeaveVoice(leave ws.VoiceLeave) bool {
	s.leaves = append(s.leaves, leave)
	return true
}

func (s *voiceSessionStub) VoiceSelf(userID, app, joinID string) models.VoiceSelf {
	s.selfOf = append(s.selfOf, [3]string{userID, app, joinID})
	return models.VoiceSelf{ChannelID: "vc", ServerID: "srv", Owner: models.VoiceOwnerThis}
}

func asCaller(req *http.Request) *http.Request {
	return req.WithContext(context.WithValue(req.Context(), ctxkeys.User, &models.User{ID: "caller"}))
}

func TestVoiceSessionLeave_EndsTheCallersCallForThatAppAndChannel(t *testing.T) {
	svc := &voiceSessionStub{}
	h := NewVoiceSessionHandler(svc, nil)
	rec := httptest.NewRecorder()

	h.Leave(rec, asCaller(httptest.NewRequest(http.MethodPost, "/api/voice/leave",
		strings.NewReader(`{"channel_id":"vc","instance_id":"phone","leave_id":"l1","join_id":"j1","reason":"tab_closed"}`))))

	if rec.Code != http.StatusOK {
		t.Fatalf("status %d, want 200", rec.Code)
	}
	want := ws.VoiceLeave{UserID: "caller", App: "phone", ChannelID: "vc", LeaveID: "l1", JoinID: "j1", Reason: "tab_closed"}
	if len(svc.leaves) != 1 || svc.leaves[0] != want {
		t.Fatalf("the service saw %v", svc.leaves)
	}
}

// An unscoped leave would end whatever call the user is in, on any device.
func TestVoiceSessionLeave_RefusesALeaveThatIsNotScoped(t *testing.T) {
	for name, body := range map[string]string{
		"no channel":         `{"instance_id":"phone"}`,
		"no app":             `{"channel_id":"vc"}`,
		"an app id too long": `{"channel_id":"vc","instance_id":"` + strings.Repeat("x", models.MaxInstanceIDLength+1) + `"}`,
		"a join id too long": `{"channel_id":"vc","instance_id":"phone","join_id":"` + strings.Repeat("x", models.MaxInstanceIDLength+1) + `"}`,
		"not json":           `leave`,
	} {
		svc := &voiceSessionStub{}
		rec := httptest.NewRecorder()

		NewVoiceSessionHandler(svc, nil).Leave(rec, asCaller(httptest.NewRequest(http.MethodPost, "/api/voice/leave", strings.NewReader(body))))

		if rec.Code != http.StatusBadRequest || len(svc.leaves) != 0 {
			t.Errorf("%s: status %d, leaves %v; want 400 and no leave", name, rec.Code, svc.leaves)
		}
	}
}

func TestVoiceSessionSelf_AnswersForTheCallerAndApp(t *testing.T) {
	svc := &voiceSessionStub{}
	rec := httptest.NewRecorder()

	NewVoiceSessionHandler(svc, nil).Self(rec, asCaller(httptest.NewRequest(http.MethodGet, "/api/voice/self?instance_id=phone&join_id=j1", nil)))

	if rec.Code != http.StatusOK || len(svc.selfOf) != 1 || svc.selfOf[0] != [3]string{"caller", "phone", "j1"} {
		t.Fatalf("status %d, service saw %v", rec.Code, svc.selfOf)
	}
	var body struct {
		Data models.VoiceSelf `json:"data"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&body); err != nil || body.Data.Owner != models.VoiceOwnerThis || body.Data.ChannelID != "vc" {
		t.Fatalf("body %+v (%v)", body.Data, err)
	}
}

func TestVoiceSessionSelf_RequiresAnApp(t *testing.T) {
	svc := &voiceSessionStub{}
	rec := httptest.NewRecorder()

	NewVoiceSessionHandler(svc, nil).Self(rec, asCaller(httptest.NewRequest(http.MethodGet, "/api/voice/self", nil)))

	if rec.Code != http.StatusBadRequest || len(svc.selfOf) != 0 {
		t.Fatalf("status %d, service saw %v; want 400", rec.Code, svc.selfOf)
	}
}

func TestVoiceSession_IsRateLimited(t *testing.T) {
	svc := &voiceSessionStub{}
	h := NewVoiceSessionHandler(svc, ratelimit.NewMessageRateLimiter(1, time.Minute, time.Minute))
	self := func() int {
		rec := httptest.NewRecorder()
		h.Self(rec, asCaller(httptest.NewRequest(http.MethodGet, "/api/voice/self?instance_id=phone", nil)))
		return rec.Code
	}

	if first, second := self(), self(); first != http.StatusOK || second != http.StatusTooManyRequests {
		t.Fatalf("statuses %d, %d; want 200 then 429", first, second)
	}
}

func TestVoiceSession_RequiresAUser(t *testing.T) {
	rec := httptest.NewRecorder()

	NewVoiceSessionHandler(&voiceSessionStub{}, nil).Self(rec, httptest.NewRequest(http.MethodGet, "/api/voice/self?instance_id=phone", nil))

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status %d, want 401", rec.Code)
	}
}
