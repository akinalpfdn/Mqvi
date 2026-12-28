package main

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/config"
	"github.com/akinalp/mqvi/handlers"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/fileacl"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/pkg/signedurl"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

// Packs, an upload, a send to a group, the picture on another member's screen and saving it, through the real routes.
func TestStickerRoutes(t *testing.T) {
	f := dbtest.New(t)
	for _, id := range []string{"a", "b", "c", "d"} {
		f.User(id)
	}
	if _, err := f.DB.Exec(`INSERT INTO friendships(id,user_id,friend_id,status) VALUES('ab','a','b','accepted'),('ac','a','c','accepted')`); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	hub := &testutil.MockBroadcaster{}
	groups := repository.NewSQLiteGroupDMRepo(f.DB)
	membership := services.NewGroupDMMembership(f.DB, groups, hub, nil)
	g, _, err := membership.Create(ctx, "a", models.CreateGroupDMRequest{Name: "Chat", FriendIDs: []string{"b", "c"}, ClientNonce: "create-0001"})
	if err != nil {
		t.Fatal(err)
	}
	member, _ := g.Member("a")

	cfg := &config.Config{}
	cfg.Upload.Dir = t.TempDir()
	pipeline := services.NewUploadPipeline(files.NewLocator(cfg.Upload.Dir, ""), nil, nil, nil, cfg.Antivirus)
	signer := signedurl.NewSigner([]byte("0123456789abcdef0123456789abcdef"), nil)
	urlSigner := &fileSignerAdapter{signer: signer, prefix: files.URLPathPrefix, ttl: time.Hour}
	users := repository.NewSQLiteUserRepo(f.DB)
	user, err := users.GetActiveByID(ctx, "d")
	if err != nil {
		t.Fatal(err)
	}
	auth := groupAuthStub{fileTokenAuthStub{claims: &models.TokenClaims{UserID: "d", TokenVersion: user.TokenVersion}}}
	acl := fileacl.NewChecker(nil, nil, nil, nil, nil, nil, nil)
	stickers := services.NewStickerService(repository.NewSQLiteStickerRepo(f.DB, 1<<20), &testutil.MockChannelPermResolver{}, pipeline, hub, urlSigner)
	uploads := ratelimit.NewMessageRateLimiter(3, time.Minute, time.Minute)
	defer uploads.Stop()
	mux := http.NewServeMux()
	initRoutes(mux, &Handlers{
		GroupChat: handlers.NewGroupChatHandler(services.NewGroupChat(f.DB, hub, nil, pipeline, 1024, nil), nil, nil, 1024, urlSigner),
		Sticker:   handlers.NewStickerHandler(stickers, uploads, nil),
	}, auth, users, nil, nil, signer, acl)
	fileLimiter := ratelimit.NewFileRateLimiter(0, 0)
	defer fileLimiter.Stop()
	registerFileEndpoint(mux, cfg, signer, auth, users, acl, fileLimiter)

	run := func(r *http.Request, actor string, want int) []byte {
		t.Helper()
		if actor != "" {
			r.Header.Set("Authorization", "Bearer "+actor)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: got %d want %d %s", r.Method, r.URL.Path, w.Code, want, w.Body.String())
		}
		return w.Body.Bytes()
	}
	call := func(method, path, body, actor string, want int, out any) {
		t.Helper()
		raw := run(httptest.NewRequest(method, path, strings.NewReader(body)), actor, want)
		if out != nil {
			if err := json.Unmarshal(raw, &struct{ Data any }{out}); err != nil {
				t.Fatal(err)
			}
		}
	}
	upload := func(pack, name string, data []byte, want int) []byte {
		t.Helper()
		var b bytes.Buffer
		form := multipart.NewWriter(&b)
		part, err := form.CreateFormFile("file", name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := part.Write(data); err != nil {
			t.Fatal(err)
		}
		if err := form.Close(); err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", "/api/stickers/packs/"+pack+"/stickers", &b)
		r.Header.Set("Content-Type", form.FormDataContentType())
		return run(r, "a", want)
	}
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewNRGBA(image.Rect(0, 0, 40, 30))); err != nil {
		t.Fatal(err)
	}

	call("GET", "/api/stickers", "", "", 401, nil)
	var mine, theirs models.StickerPack
	call("POST", "/api/stickers/packs", `{"name":"Mine"}`, "a", 201, &mine)
	call("POST", "/api/stickers/packs", `{"name":"  "}`, "a", 400, nil)
	call("POST", "/api/stickers/packs", `{"name":"Saved"}`, "b", 201, &theirs)
	// The name a client gives decides nothing: this is a picture, and a page called .png is not.
	upload(mine.ID, "evil.html", picture.Bytes(), 201)
	var refused pkg.APIResponse
	if err := json.Unmarshal(upload(mine.ID, "page.png", []byte("<html></html>"), 400), &refused); err != nil || refused.Code != pkg.CodeStickerInvalidImage {
		t.Fatalf("refusal %+v, %v", refused, err)
	}
	upload("nope", "a.png", picture.Bytes(), 404)
	upload(mine.ID, "a.png", picture.Bytes(), 429)

	var library models.StickerLibrary
	call("GET", "/api/stickers", "", "a", 200, &library)
	if len(library.Packs) != 1 || len(library.Packs[0].Stickers) != 1 || library.Limits.MaxEdge != models.MaxStickerEdge {
		t.Fatalf("library %+v", library)
	}
	sticker := library.Packs[0].Stickers[0]

	path := "/api/group-dms/" + g.ID + "/messages"
	var sent models.GroupMessage
	call("POST", path, `{"membership_id":"`+member.ID+`","client_nonce":"nonce-0001","sticker_id":"`+sticker.ID+`"}`, "a", 201, &sent)
	var history models.GroupHistory
	call("GET", path, "", "b", 200, &history)
	seen := history.Messages[len(history.Messages)-1].Sticker
	if seen == nil || sent.Sticker == nil || *seen != *sent.Sticker || seen.FileURL != sticker.FileURL {
		t.Fatalf("sent %+v, seen %+v, picker %+v", sent.Sticker, seen, sticker)
	}
	// An <img> carries no Authorization header; the signature alone opens the picture.
	if got := run(httptest.NewRequest("GET", seen.FileURL, nil), "", 200); !bytes.Equal(got, picture.Bytes()) {
		t.Fatal("another picture")
	}
	run(httptest.NewRequest("GET", strings.Split(seen.FileURL, "?")[0], nil), "", 401)

	save := `{"kind":"group","message_id":"` + sent.ID + `"}`
	call("POST", "/api/stickers/packs/"+theirs.ID+"/saved", save, "b", 201, nil)
	var outsiders models.StickerPack
	call("POST", "/api/stickers/packs", `{"name":"Out"}`, "d", 201, &outsiders)
	call("POST", "/api/stickers/packs/"+outsiders.ID+"/saved", save, "d", 404, nil)

	call("PUT", "/api/stickers/order", `{"ids":["`+mine.ID+`"]}`, "a", 200, nil)
	call("PUT", "/api/stickers/packs/"+mine.ID+"/order", `{"ids":[]}`, "a", 409, nil)
	call("PATCH", "/api/stickers/packs/"+mine.ID, `{"name":"New"}`, "a", 200, nil)
	call("POST", "/api/stickers/packs/"+mine.ID+"/stickers/"+sticker.ID+"/move", `{"pack_id":"`+theirs.ID+`"}`, "a", 404, nil)
	call("DELETE", "/api/stickers/packs/"+mine.ID+"/stickers/"+sticker.ID, "", "a", 200, nil)
	call("DELETE", "/api/stickers/packs/"+mine.ID, "", "a", 200, nil)
	call("DELETE", "/api/stickers/packs/"+mine.ID, "", "a", 404, nil)
}
