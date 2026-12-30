package main

import (
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/handlers"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/pkg/signedurl"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

// Search, suggestions, crossing out and the limits, through the real routes.
func TestFriendFinderRoutes(t *testing.T) {
	f := dbtest.New(t)
	for _, id := range []string{"a", "b", "c", "blocker"} {
		f.User(id)
	}
	if _, err := f.DB.Exec(`
		UPDATE users SET avatar_url = '/api/files/avatars/c/c.png', email = 'c@example.com', status = 'online' WHERE id = 'c';
		INSERT INTO friendships(id,user_id,friend_id,status) VALUES('ab','a','b','accepted'),('bc','b','c','accepted'),('xa','blocker','a','blocked'),('xb','blocker','b','accepted');`); err != nil {
		t.Fatal(err)
	}
	hub := &testutil.MockEventPublisher{}
	signer := &fileSignerAdapter{
		signer: signedurl.NewSigner([]byte("0123456789abcdef0123456789abcdef"), nil), prefix: files.URLPathPrefix, ttl: time.Hour,
	}
	users := repository.NewSQLiteUserRepo(f.DB)
	limit := func(n int) *ratelimit.MessageRateLimiter {
		l := ratelimit.NewMessageRateLimiter(n, time.Minute, time.Minute)
		t.Cleanup(l.Stop)
		return l
	}
	mux := http.NewServeMux()
	initRoutes(mux, &Handlers{
		Friendship: handlers.NewFriendshipHandler(services.NewFriendshipService(repository.NewSQLiteFriendshipRepo(f.DB), users, hub, signer,
			services.NewRelations(repository.NewSQLiteFriendshipRepo(f.DB), hub)), limit(2)),
		FriendFinder: handlers.NewFriendFinderHandler(
			services.NewFriendFinderService(repository.NewSQLiteFriendFinderRepo(f.DB), hub, signer), limit(5), limit(5)),
	}, groupAuthStub{}, users, nil, nil, nil, nil)

	call := func(method, path, body, actor string, want int, out any) {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if actor != "" {
			r.Header.Set("Authorization", "Bearer "+actor)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: got %d want %d %s", method, path, w.Code, want, w.Body.String())
		}
		if out != nil {
			if err := json.Unmarshal(w.Body.Bytes(), &struct{ Data any }{out}); err != nil {
				t.Fatal(err)
			}
		}
	}
	keys := func(row map[string]any) string { return strings.Join(slices.Sorted(maps.Keys(row)), " ") }

	call("GET", "/api/friends/search?q=user", "", "", 401, nil)
	call("GET", "/api/friends/suggestions", "", "", 401, nil)

	var found []map[string]any
	call("GET", "/api/friends/search?q=user_c", "", "a", 200, &found)
	if len(found) != 1 || keys(found[0]) != "avatar_url display_name relation user_id username" ||
		!strings.HasPrefix(found[0]["avatar_url"].(string), "/api/files/avatars/c/c.png?") || found[0]["relation"] != "none" {
		t.Fatalf("found %v", found)
	}
	// Whoever blocked the user and a name nobody has get the same answer.
	for _, name := range []string{"user_blocker", "user_nobody"} {
		found = nil
		call("GET", "/api/friends/search?q="+name, "", "a", 200, &found)
		if found == nil || len(found) != 0 {
			t.Fatalf("%s: %v, want an empty list", name, found)
		}
	}
	call("GET", "/api/friends/search?q="+url.QueryEscape(strings.Repeat("ş", 65)), "", "a", 400, nil)

	var suggestions []map[string]any
	call("GET", "/api/friends/suggestions", "", "a", 200, &suggestions)
	if len(suggestions) != 1 || suggestions[0]["user_id"] != "c" || suggestions[0]["mutual_friends"] != 1.0 ||
		keys(suggestions[0]) != "avatar_url display_name mutual_friends same_group same_server user_id username" {
		t.Fatalf("suggestions %v", suggestions)
	}
	for _, id := range []string{"c", "nobody", "blocker"} {
		call("DELETE", "/api/friends/suggestions/"+id, "", "a", 200, nil)
	}
	suggestions = nil
	call("GET", "/api/friends/suggestions", "", "a", 200, &suggestions)
	if suggestions == nil || len(suggestions) != 0 {
		t.Fatalf("suggestions after the cross: %v, want an empty list", suggestions)
	}

	// The limits are apart, and each is the user's own.
	call("GET", "/api/friends/suggestions", "", "a", 429, nil)
	call("GET", "/api/friends/search?q=user", "", "a", 200, nil)
	call("GET", "/api/friends/search?q=user", "", "a", 429, nil)
	call("GET", "/api/friends/search?q=user", "", "b", 200, nil)
	var sent models.FriendshipWithUser
	call("POST", "/api/friends/requests", `{"username":"user_c"}`, "a", 201, &sent)
	call("POST", "/api/friends/requests", `{"username":"user_nobody"}`, "a", 404, nil)
	call("POST", "/api/friends/requests", `{"username":"user_nobody"}`, "a", 429, nil)
}
