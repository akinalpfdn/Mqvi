package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/config"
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

func TestGroupDMUploadAndRevocableFileAccess(t *testing.T) {
	f := dbtest.New(t)
	for _, id := range []string{"a", "b", "c", "d"} {
		f.User(id)
	}
	if _, err := f.DB.Exec(`INSERT INTO friendships(id,user_id,friend_id,status)
 VALUES('ab','a','b','accepted'),('ac','a','c','accepted'),('ad','a','d','accepted')`); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewSQLiteGroupDMRepo(f.DB)
	hub := &testutil.MockBroadcaster{}
	service := services.NewGroupDMMembership(f.DB, repo, hub)
	ctx := t.Context()
	g, _, err := service.Create(ctx, "a", models.CreateGroupDMRequest{Name: "Chat", FriendIDs: []string{"b", "c"}, ClientNonce: "create-0001"})
	if err != nil {
		t.Fatal(err)
	}
	a, _ := g.Member("a")
	cfg := &config.Config{}
	cfg.Upload.Dir = t.TempDir()
	locator := files.NewLocator(cfg.Upload.Dir, "")
	pipeline := services.NewUploadPipeline(locator, nil, nil, nil, cfg.Antivirus)
	chat := services.NewGroupChat(f.DB, hub, nil, pipeline, 1024, 5)
	signer := signedurl.NewSigner([]byte("0123456789abcdef0123456789abcdef"), nil)
	acl := fileacl.NewChecker(nil, nil, nil, nil, nil, nil, nil).WithGroupFiles(repo)
	users := repository.NewSQLiteUserRepo(f.DB)
	user, err := users.GetActiveByID(ctx, "d")
	if err != nil {
		t.Fatal(err)
	}
	auth := groupAuthStub{fileTokenAuthStub{claims: &models.TokenClaims{UserID: "d", TokenVersion: user.TokenVersion}}}
	mux := http.NewServeMux()
	urlSigner := &fileSignerAdapter{signer: signer, prefix: files.URLPathPrefix, ttl: time.Hour}
	initRoutes(mux, &Handlers{
		GroupDM:   handlers.NewGroupDMHandler(service, nil, urlSigner),
		GroupChat: handlers.NewGroupChatHandler(chat, nil, nil, 1024, urlSigner),
	}, auth, users, nil, nil, signer, acl)
	limiter := ratelimit.NewFileRateLimiter(100, 100)
	defer limiter.Stop()
	registerFileEndpoint(mux, cfg, signer, auth, users, acl, limiter)
	path := "/api/group-dms/" + g.ID + "/messages"
	run := func(r *http.Request, actor string, want int) *httptest.ResponseRecorder {
		t.Helper()
		if actor != "" {
			r.Header.Set("Authorization", "Bearer "+actor)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s: got %d want %d %s", r.URL.Path, w.Code, want, w.Body.String())
		}
		return w
	}
	// The web view loads avatars in <img> without a file cookie or an Authorization header.
	avatar, err := locator.SaveFile(files.KindAvatar, "a", "profile.png", func(dst *os.File) error {
		_, err := dst.WriteString("avatar")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.DB.Exec("UPDATE users SET avatar_url=? WHERE id='a'", avatar); err != nil {
		t.Fatal(err)
	}
	checkAvatar := func(url *string) {
		t.Helper()
		if url == nil || run(httptest.NewRequest("GET", *url, nil), "", 200).Body.String() != "avatar" {
			t.Fatal("missing group member avatar")
		}
	}
	run(httptest.NewRequest("GET", avatar, nil), "", 401)
	var roster struct{ Data models.GroupDM }
	if err := json.Unmarshal(run(httptest.NewRequest("GET", "/api/group-dms/"+g.ID, nil), "b", 200).Body.Bytes(), &roster); err != nil {
		t.Fatal(err)
	}
	member, _ := roster.Data.Member("a")
	checkAvatar(member.AvatarURL)
	run(httptest.NewRequest("GET", path, nil), "d", 404)
	run(httptest.NewRequest("POST", path, strings.NewReader(`{"encryption_version":1,"content":"no downgrade"}`)), "a", 400)
	upload := func(nonce string, want int) *httptest.ResponseRecorder {
		t.Helper()
		var b bytes.Buffer
		form := multipart.NewWriter(&b)
		if err := form.WriteField("membership_id", a.ID); err != nil {
			t.Fatal(err)
		}
		if err := form.WriteField("client_nonce", nonce); err != nil {
			t.Fatal(err)
		}
		part, err := form.CreateFormFile("files", "chat.txt")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := fmt.Fprint(part, "hello"); err != nil {
			t.Fatal(err)
		}
		if err := form.Close(); err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", path, &b)
		r.Header.Set("Content-Type", form.FormDataContentType())
		return run(r, "a", want)
	}
	var result struct{ Data models.GroupMessage }
	if err := json.Unmarshal(upload("first-000", 201).Body.Bytes(), &result); err != nil || len(result.Data.Attachments) != 1 {
		t.Fatalf("response %+v %v", result, err)
	}
	checkAvatar(result.Data.Author.AvatarURL)
	reply := fmt.Sprintf(`{"membership_id":"%s","client_nonce":"reply-000","content":"yes","reply_to":"%s"}`, a.ID, result.Data.ID)
	run(httptest.NewRequest("POST", path, strings.NewReader(reply)), "a", 201)
	var history struct{ Data models.GroupHistory }
	if err := json.Unmarshal(run(httptest.NewRequest("GET", path+"?q=yes", nil), "b", 200).Body.Bytes(), &history); err != nil || len(history.Data.Messages) != 1 || history.Data.Messages[0].Reply == nil {
		t.Fatalf("missing reply: %v", err)
	}
	checkAvatar(history.Data.Messages[0].Author.AvatarURL)
	checkAvatar(history.Data.Messages[0].Reply.Author.AvatarURL)
	upload("first-000", 200)
	upload("second-000", 413)
	file := result.Data.Attachments[0].FileURL
	signed := signer.Sign(file, time.Hour)
	run(httptest.NewRequest("GET", signed, nil), "", 401)
	run(httptest.NewRequest("GET", signed, nil), "d", 401)
	v := models.GroupDMVersion{GroupID: g.ID, MembershipID: a.ID, Revision: g.Revision}
	if _, err := service.Add(ctx, "a", v, []string{"d"}); err != nil {
		t.Fatal(err)
	}
	for _, url := range []string{signed, file} {
		w := run(httptest.NewRequest("GET", url, nil), "d", 200)
		if w.Body.String() != "hello" || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Fatal("invalid file or cache policy")
		}
	}
	v.Revision++
	if err := service.Remove(ctx, "a", v, "d"); err != nil {
		t.Fatal(err)
	}
	run(httptest.NewRequest("GET", signed, nil), "d", 401)
	run(httptest.NewRequest("GET", file, nil), "d", 401)
	run(httptest.NewRequest("DELETE", path+"/"+result.Data.ID, strings.NewReader(fmt.Sprintf(`{"membership_id":"%s"}`, a.ID))), "a", 200)
	if err := json.Unmarshal(upload("third-000", 201).Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if _, err := users.HardDeleteUser(ctx, "a", true); err != nil {
		t.Fatal(err)
	}
	if ok, err := repo.HasGroupFile(ctx, "c", result.Data.Attachments[0].FileURL); err != nil || ok {
		t.Fatalf("account upload still accessible: %t %v", ok, err)
	}
	if _, err := service.Get(ctx, "c", g.ID); err != nil {
		t.Fatal(err)
	}
}
