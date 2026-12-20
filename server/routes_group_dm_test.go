package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/handlers"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/fileacl"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/pkg/signedurl"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

type groupAuthStub struct{ fileTokenAuthStub }

func (groupAuthStub) ValidateAccessToken(token string) (*models.TokenClaims, error) {
	return &models.TokenClaims{UserID: token}, nil
}

func TestGroupDMRoutes(t *testing.T) {
	f := dbtest.New(t)
	for _, u := range []string{"a", "b", "c", "outsider"} {
		f.User(u)
	}
	if _, err := f.DB.Exec(`UPDATE users SET avatar_url='/api/files/avatars/a/photo.png' WHERE id IN ('a','b')`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.DB.Exec(`UPDATE users SET avatar_url='/api/files/avatars/c/photo.png?exp=0&sig=invalid' WHERE id='c'`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.DB.Exec(`INSERT INTO friendships(id,user_id,friend_id,status) VALUES('ab','a','b','accepted'),('ac','a','c','accepted')`); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewSQLiteGroupDMRepo(f.DB)
	service := services.NewGroupDMMembership(f.DB, repo, &testutil.MockBroadcaster{}, nil)
	limiter := ratelimit.NewMessageRateLimiter(20, time.Minute, time.Minute)
	defer limiter.Stop()
	mux := http.NewServeMux()
	signer := signedurl.NewSigner([]byte("0123456789abcdef0123456789abcdef"), nil)
	groupHandler := handlers.NewGroupDMHandler(service, limiter, &fileSignerAdapter{signer: signer, prefix: files.URLPathPrefix, ttl: time.Hour})
	calls := services.NewGroupCalls(f.DB, &services.P2PCallService{}, nil, nil)
	initRoutes(mux, &Handlers{GroupDM: groupHandler, GroupCalls: handlers.NewGroupCallHandler(groupHandler, calls)}, groupAuthStub{}, repository.NewSQLiteUserRepo(f.DB), nil, nil,
		signer, fileacl.NewChecker(nil, nil, nil, nil, nil, nil, nil))
	call := func(actor, method, path, body string, status int) json.RawMessage {
		t.Helper()
		req := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		if actor != "" {
			req.Header.Set("Authorization", "Bearer "+actor)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s as %s: %d want %d: %s", method, path, actor, w.Code, status, w.Body.String())
		}
		var result struct {
			Data json.RawMessage `json:"data"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result.Data
	}
	const req = `{"name":"Ekip","client_nonce":"create-0001","friend_ids":["b","c"]}`
	call("", "POST", "group-dms", req, 401)
	call("a", "POST", "group-dms", req+"{}", 400)
	call("a", "POST", "group-dms", `{"name":"`+strings.Repeat("x", 17000)+`"}`, 400)
	call("a", "POST", "group-dms", `{"owner_id":"b"}`, 400)
	raw := call("a", "POST", "group-dms", req, 201)
	var g models.GroupDM
	if err := json.Unmarshal(raw, &g); err != nil || len(g.Members) != 3 {
		t.Fatalf("create: %s err=%v", raw, err)
	}
	for _, data := range []json.RawMessage{raw, call("a", "POST", "group-dms", req, 200)} {
		var roster models.GroupDM
		if err := json.Unmarshal(data, &roster); err != nil {
			t.Fatal(err)
		}
		owner, _ := roster.Member("a")
		other, _ := roster.Member("b")
		invalid, _ := roster.Member("c")
		if owner.AvatarURL == nil || signer.VerifyURL(*owner.AvatarURL) != nil || other.AvatarURL != nil || invalid.AvatarURL != nil {
			t.Fatal("creation and retry must only sign the member's own avatar")
		}
	}
	path := "group-dms/" + g.ID
	call("outsider", "GET", path, "", 404)
	call("c", "GET", path, "", 200)
	call("", "GET", "group-calls/current", "", 401)
	call("a", "GET", "group-calls/current", "", 200)
	call("a", "GET", path+"/call", "", 200)
	call("a", "POST", path+"/call", `{"action":"start","user_id":"b"}`, 400)
	call("a", "POST", path+"/call", `{"action":"start"}`, 403)
	version := func(actor string, revision int, extra string) string {
		m, _ := g.Member(actor)
		return fmt.Sprintf(`{"membership_id":"%s","revision":%d%s}`, m.ID, revision, extra)
	}
	call("b", "PATCH", path+"/members/c", version("b", 1, `,"is_admin":true`), 403)
	call("a", "PATCH", path+"/members/c", version("a", 1, ""), 400)
	call("a", "PATCH", path+"/members/c", version("a", 1, `,"is_admin":true`), 200)
	call("a", "DELETE", path+"/members/c", version("a", 1, ""), 409)
	call("c", "PUT", path, version("c", 2, `,"name":"New","description":"first\nsecond"`), 200)
	call("b", "POST", path+"/leave", version("b", 3, ""), 200)
	raw = call("a", "POST", path+"/members", version("a", 4, `,"friend_ids":["b"]`), 200)
	if !strings.Contains(string(raw), `"invited_ids":["b"]`) {
		t.Fatalf("missing pending result: %s", raw)
	}
	raw = call("b", "GET", "group-dms", "", 200)
	var page models.GroupDMPage
	if err := json.Unmarshal(raw, &page); err != nil || len(page.Items) != 1 || page.Items[0].Name != "New" || strings.Contains(string(raw), "membership_id") {
		t.Fatalf("invitation: %s", raw)
	}
	call("b", "GET", path, "", 404)
	respond := "group-dm-invitations/" + page.Items[0].InvitationID + "/respond"
	call("c", "POST", respond, `{"accept":true}`, 404)
	call("b", "POST", respond, `{}`, 400)
	call("b", "POST", respond, `{"accept":true}`, 200)
	call("b", "GET", path, "", 200)
	call("b", "POST", path+"/leave", version("b", 6, ""), 409)
	call("a", "DELETE", path+"/members/b", version("a", 6, ""), 200)
	call("a", "PUT", path+"/owner/c", version("a", 7, ""), 200)
	call("a", "DELETE", path+"/members/c", version("a", 8, ""), 403)
}
