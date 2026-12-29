package main

import (
	"bytes"
	"encoding/json"
	"fmt"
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
	uploads := ratelimit.NewMessageRateLimiter(4, time.Minute, time.Minute)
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
	uploadTo := func(path, pack, name string, data []byte, want int) []byte {
		t.Helper()
		var b bytes.Buffer
		form := multipart.NewWriter(&b)
		if err := form.WriteField("pack_id", pack); err != nil {
			t.Fatal(err)
		}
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
		r := httptest.NewRequest("POST", path, &b)
		r.Header.Set("Content-Type", form.FormDataContentType())
		return run(r, "a", want)
	}
	upload := func(pack, name string, data []byte, want int) []byte {
		t.Helper()
		return uploadTo("/api/stickers", pack, name, data, want)
	}
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewNRGBA(image.Rect(0, 0, 40, 30))); err != nil {
		t.Fatal(err)
	}

	call("GET", "/api/stickers", "", "", 401, nil)
	var madeMine, madeTheirs models.StickerChange
	call("POST", "/api/stickers/packs", `{"name":"Mine"}`, "a", 201, &madeMine)
	call("POST", "/api/stickers/packs", `{"name":"  "}`, "a", 400, nil)
	call("POST", "/api/stickers/packs", `{"name":"Theirs"}`, "b", 201, &madeTheirs)
	mine, theirs := madeMine.Pack, madeTheirs.Pack
	// The name a client gives decides nothing: this is a picture, and a page called .png is not.
	upload(mine.ID, "evil.html", picture.Bytes(), 201)
	var refused pkg.APIResponse
	if err := json.Unmarshal(upload(mine.ID, "page.png", []byte("<html></html>"), 400), &refused); err != nil || refused.Code != pkg.CodeStickerInvalidImage {
		t.Fatalf("refusal %+v, %v", refused, err)
	}
	upload("nope", "a.png", picture.Bytes(), 404)
	var keyboard bytes.Buffer
	if err := png.Encode(&keyboard, image.NewNRGBA(image.Rect(0, 0, 50, 50))); err != nil {
		t.Fatal(err)
	}
	var handed struct{ Data models.Sticker }
	if err := json.Unmarshal(uploadTo("/api/stickers/outgoing", "", "k.png", keyboard.Bytes(), 201), &handed); err != nil {
		t.Fatal(err)
	}
	upload(mine.ID, "a.png", picture.Bytes(), 429)

	var library models.StickerLibrary
	call("GET", "/api/stickers", "", "a", 200, &library)
	if len(library.Stickers) != 1 || len(library.Packs) != 1 || len(library.Packs[0].StickerIDs) != 1 || library.Limits.MaxEdge != models.MaxStickerEdge {
		t.Fatalf("library %+v", library)
	}
	sticker := library.Stickers[0]
	var news models.StickerLibrary
	call("GET", fmt.Sprintf("/api/stickers?since=%d", library.Revision), "", "a", 200, &news)
	if news.Full || len(news.Stickers) != 0 || len(news.Packs) != 0 || news.Revision != library.Revision || len(news.PackOrder) != 1 {
		t.Fatalf("nothing changed: %+v", news)
	}
	call("GET", "/api/stickers?since=x", "", "a", 400, nil)

	path := "/api/group-dms/" + g.ID + "/messages"
	var sent models.GroupMessage
	call("POST", path, `{"membership_id":"`+member.ID+`","client_nonce":"nonce-0001","sticker_id":"`+sticker.ID+`"}`, "a", 201, &sent)
	call("POST", path, `{"membership_id":"`+member.ID+`","client_nonce":"nonce-0002","sticker_id":"`+handed.Data.ID+`"}`, "a", 201, nil)
	call("POST", path, `{"membership_id":"`+member.ID+`","client_nonce":"nonce-0003","sticker_id":"`+sticker.ID+`"}`, "a", 201, &sent)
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
	var saved models.StickerChange
	call("POST", "/api/stickers/saved", save, "b", 201, &saved)
	call("POST", "/api/stickers/saved", save, "d", 404, nil)
	if saved.Sticker == nil || saved.Sticker.ID != sticker.ID {
		t.Fatalf("saved %+v", saved)
	}
	ids := `{"ids":["` + sticker.ID + `"]}`
	call("POST", "/api/stickers/packs/"+theirs.ID+"/stickers", ids, "b", 200, nil)
	call("POST", "/api/stickers/packs/"+theirs.ID+"/stickers", ids, "a", 404, nil)
	call("POST", "/api/stickers/packs/"+theirs.ID+"/stickers/remove", ids, "a", 404, nil)
	call("GET", "/api/stickers", "", "b", 200, &library)
	if len(library.Packs[0].StickerIDs) != 1 {
		t.Fatalf("library %+v", library)
	}

	call("PUT", "/api/stickers/order", `{"ids":["`+mine.ID+`"]}`, "a", 200, nil)
	call("PUT", "/api/stickers/packs/"+mine.ID+"/order", `{"ids":[]}`, "a", 409, nil)
	// The order of a pack with everything in it has to fit in a request: it is read and then refused as another set, not as a broken body.
	full := make([]string, models.MaxStickersPerUser)
	for i := range full {
		full[i] = fmt.Sprintf("%032x", i)
	}
	order, err := json.Marshal(map[string][]string{"ids": full})
	if err != nil {
		t.Fatal(err)
	}
	call("PUT", "/api/stickers/packs/"+mine.ID+"/order", string(order), "a", 409, nil)
	call("PATCH", "/api/stickers/packs/"+mine.ID, `{"name":"New"}`, "a", 200, nil)
	call("POST", "/api/stickers/packs/"+mine.ID+"/stickers/remove", ids, "a", 200, nil)
	call("POST", "/api/stickers/remove", ids, "a", 200, nil)
	call("DELETE", "/api/stickers/packs/"+mine.ID, "", "a", 200, nil)
	call("DELETE", "/api/stickers/packs/"+mine.ID, "", "a", 404, nil)
}
