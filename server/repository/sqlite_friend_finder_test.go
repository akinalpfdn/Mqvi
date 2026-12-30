package repository

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

type finderFixture struct {
	*dbtest.Fixture
	t    *testing.T
	repo FriendFinderRepository
	n    int
}

func newFinderFixture(t *testing.T) *finderFixture {
	f := dbtest.New(t)
	return &finderFixture{Fixture: f, t: t, repo: NewSQLiteFriendFinderRepo(f.DB)}
}

func (f *finderFixture) exec(query string, args ...any) {
	f.t.Helper()
	if _, err := f.DB.Exec(query, args...); err != nil {
		f.t.Fatalf("%v\n  query: %s", err, query)
	}
}

// person adds an account whose id is its username.
func (f *finderFixture) person(username, displayName string) {
	f.t.Helper()
	f.exec(`INSERT INTO users (id, username, display_name, password_hash) VALUES (?1, ?1, NULLIF(?2, ''), 'x')`, username, displayName)
}

func (f *finderFixture) relate(from, to, status string) {
	f.t.Helper()
	f.n++
	f.exec(`INSERT INTO friendships (id, user_id, friend_id, status) VALUES (?, ?, ?, ?)`, fmt.Sprintf("f%d", f.n), from, to, status)
}

func (f *finderFixture) server(id string, members ...string) {
	f.t.Helper()
	f.Server(dbtest.ServerSeed{ID: id, OwnerID: members[0]})
	for _, member := range members {
		f.exec(`INSERT OR IGNORE INTO server_members (server_id, user_id) VALUES (?, ?)`, id, member)
	}
}

func (f *finderFixture) group(id string, members ...string) {
	f.t.Helper()
	// One statement run: the group and its owner refer to each other.
	query := fmt.Sprintf(`BEGIN; INSERT INTO group_dms (id, name, owner_id) VALUES ('%[1]s', '%[1]s', '%[2]s');`, id, members[0])
	for _, member := range members {
		query += fmt.Sprintf(` INSERT INTO group_dm_members (group_id, user_id) VALUES ('%s', '%s');`, id, member)
	}
	f.exec(query + ` COMMIT;`)
}

func (f *finderFixture) search(typed string) []models.FoundPerson {
	f.t.Helper()
	people, err := f.repo.Search(context.Background(), "me", typed, 8)
	if err != nil {
		f.t.Fatalf("search %q: %v", typed, err)
	}
	return people
}

func (f *finderFixture) found(typed string) string {
	f.t.Helper()
	names := []string{}
	for _, p := range f.search(typed) {
		names = append(names, p.Username)
	}
	return strings.Join(names, " ")
}

func (f *finderFixture) suggest() []models.FriendSuggestion {
	f.t.Helper()
	suggestions, err := f.repo.Suggest(context.Background(), "me", 20)
	if err != nil {
		f.t.Fatalf("suggest: %v", err)
	}
	return suggestions
}

func (f *finderFixture) suggested() string {
	f.t.Helper()
	names := []string{}
	for _, s := range f.suggest() {
		names = append(names, s.Username)
	}
	return strings.Join(names, " ")
}

func TestFriendFinderSearch_ShouldFindByTheBeginningOfTheUsernameOrOfAWordOfTheDisplayName(t *testing.T) {
	f := newFinderFixture(t)
	f.person("me", "")
	f.person("sulenur", "")
	f.person("p1", "Şule Çağ")
	f.person("yildiz", "Ayşe Yılmaz")
	f.person("isil", "IŞIL İnci")
	f.person("dark_knight", "The_Batman")
	f.person("zoe", "🔥Zoé")
	f.person("decomposed", "Go\u0308kc\u0327e")
	f.person("cjk", "山田太郎")

	for typed, want := range map[string]string{
		"sul":          "p1 sulenur",
		"ŞUL":          "p1 sulenur",
		"şul":          "p1 sulenur",
		"cag":          "p1",
		"ayse yil":     "yildiz",
		"yıl ayş":      "yildiz",
		"yilmaz":       "yildiz",
		"YILMAZ":       "yildiz",
		"ışıl":         "isil",
		"işil":         "isil",
		"inci":         "isil",
		"İNCİ":         "isil",
		"dark_k":       "dark_knight",
		"DARK_KNIGHT":  "dark_knight",
		"knight":       "", // not the beginning of the username
		"batman":       "dark_knight",
		"the_bat":      "dark_knight",
		"zoe":          "zoe",
		"gökçe":        "decomposed",
		"gokce":        "decomposed",
		"山田":           "cjk",
		"  sul  ":      "p1 sulenur",
		"ule":          "", // the middle of a word
		"ayse mehmet":  "",
		"s":            "",
		"":             "",
		"   ":          "",
		"🔥":            "",
		"❤️":           "",
		"_":            "",
		"__":           "",
		"%":            "",
		`"`:            "",
		`""""`:         "",
		`sul"`:         "p1 sulenur",
		`sul*`:         "p1 sulenur",
		`"sul" OR me`:  "",
		"sul NOT nur":  "",
		"NEAR(sul)":    "",
		"username:sul": "",
		"-sul":         "p1 sulenur",
		"^sul":         "p1 sulenur",
		"AND":          "",
		"sul)":         "p1 sulenur",
		"sul\x00":      "p1 sulenur",
	} {
		if got := f.found(typed); got != want {
			t.Errorf("%q found %q, want %q", typed, got, want)
		}
	}
}

func TestFriendFinderSearch_ShouldFollowRenamesDeletionsAndRestores(t *testing.T) {
	ctx, f := context.Background(), newFinderFixture(t)
	users := NewSQLiteUserRepo(f.DB)
	f.person("me", "")
	f.person("oldname", "Old Label")

	name, display, none := "newname", "Işık_New Label", ""
	if _, err := users.UpdateProfile(ctx, "oldname", &models.UpdateProfileRequest{Username: &name, DisplayName: &display}); err != nil {
		t.Fatal(err)
	}
	if got := f.found("old") + "|" + f.found("newname") + "|" + f.found("new lab") + "|" + f.found("isik"); got != "|newname|newname|newname" {
		t.Fatalf("after the rename: %q", got)
	}
	if _, err := users.UpdateProfile(ctx, "oldname", &models.UpdateProfileRequest{DisplayName: &none}); err != nil {
		t.Fatal(err)
	}
	if got := f.found("label"); got != "" {
		t.Fatalf("a cleared display name is still found: %q", got)
	}

	if err := users.SoftDelete(ctx, "oldname", false); err != nil {
		t.Fatal(err)
	}
	if got := f.found("newname"); got != "" {
		t.Fatalf("a deleted account is found: %q", got)
	}
	if err := users.Restore(ctx, "oldname"); err != nil {
		t.Fatal(err)
	}
	if got := f.found("newname"); got != "newname" {
		t.Fatalf("a restored account is not found: %q", got)
	}
	if _, err := users.HardDeleteUser(ctx, "oldname", false); err != nil {
		t.Fatal(err)
	}
	if got := f.found("newname") + f.found("deleted"); got != "" {
		t.Fatalf("a tombstone is found: %q", got)
	}
	var left int
	if err := f.DB.QueryRow(`SELECT COUNT(*) FROM users_fts WHERE users_fts MATCH 'newname'`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the index still holds the erased name: %d, %v", left, err)
	}
}

func TestFriendFinderSearch_ShouldLeaveOutWhoMustNotBeFoundAndSayWhatTheOthersAre(t *testing.T) {
	f := newFinderFixture(t)
	for _, name := range []string{"me", "ali_stranger", "ali_friend", "ali_friend2", "ali_in", "ali_out", "ali_blocked", "ali_blocker", "ali_banned", "ali_off", "ali_off_friend"} {
		f.person(name, "Ali")
	}
	f.exec(`UPDATE users SET display_name = 'Ali' WHERE id = 'me'`)
	f.exec(`UPDATE users SET is_platform_banned = 1 WHERE id = 'ali_banned'`)
	f.exec(`UPDATE users SET can_be_suggested = 0 WHERE id LIKE 'ali_off%'`)
	f.relate("me", "ali_friend", "accepted")
	f.relate("ali_friend2", "me", "accepted")
	f.relate("ali_in", "me", "pending")
	f.relate("me", "ali_out", "pending")
	f.relate("me", "ali_blocked", "blocked")
	f.relate("ali_blocker", "me", "blocked")
	f.relate("me", "ali_off_friend", "accepted")

	got := map[string]string{}
	for _, p := range f.search("ali") {
		got[p.Username] = string(p.Relation)
		if open := p.Relation == models.FriendRelationIncoming || p.Relation == models.FriendRelationOutgoing; open != (p.RequestID != nil) {
			t.Errorf("%s: request id %v with relation %s", p.Username, p.RequestID, p.Relation)
		}
	}
	want := map[string]string{
		"ali_stranger": "none", "ali_friend": "friend", "ali_friend2": "friend", "ali_in": "incoming", "ali_out": "outgoing", "ali_off_friend": "friend",
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	// The full name does not tell them apart from nobody either.
	for _, hidden := range []string{"ali_blocked", "ali_blocker", "ali_banned", "ali_off", "nobody_at_all"} {
		if found := f.found(hidden); strings.Contains(" "+found+" ", " "+hidden+" ") {
			t.Errorf("%s was found", hidden)
		}
	}
}

func TestFriendFinderSearch_ShouldPutTheExactUsernameFirstThenPeopleNearby(t *testing.T) {
	f := newFinderFixture(t)
	f.person("me", "")
	for i := range 12 {
		f.person(fmt.Sprintf("can%d", i), "")
	}
	f.person("can", "")
	f.person("cansu_long_name", "")
	f.person("canan_group", "")
	f.server("s", "me", "cansu_long_name")
	f.group("g", "me", "canan_group")

	got := f.search("CAN")
	if len(got) != 8 || got[0].Username != "can" || got[1].Username != "canan_group" || got[2].Username != "cansu_long_name" {
		t.Fatalf("got %d: %+v", len(got), got)
	}
}

func TestFriendFinderSuggest_ShouldOrderByMutualFriendsThenGroupThenServer(t *testing.T) {
	f := newFinderFixture(t)
	for _, name := range []string{"me", "f1", "f2", "f3", "two", "one", "ingroup", "inserver", "stranger"} {
		f.person(name, "")
	}
	f.relate("me", "f1", "accepted")
	f.relate("f2", "me", "accepted")
	f.relate("me", "f3", "pending") // no friend yet: its friends are not mutual
	f.relate("two", "f1", "accepted")
	f.relate("f2", "two", "accepted")
	f.relate("two", "f2", "accepted") // crossed requests, both accepted: still one friend
	f.relate("f1", "one", "accepted")
	f.relate("f2", "one", "pending")
	f.relate("f3", "stranger", "accepted")
	f.group("g", "me", "ingroup", "one")
	f.server("s", "me", "inserver", "ingroup")

	got := f.suggest()
	want := []models.FriendSuggestion{
		{UserID: "two", Username: "two", MutualFriends: 2},
		{UserID: "one", Username: "one", MutualFriends: 1, SameGroup: true},
		{UserID: "ingroup", Username: "ingroup", SameGroup: true, SameServer: true},
		{UserID: "inserver", Username: "inserver", SameServer: true},
	}
	if !slices.Equal(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

func TestFriendFinderSuggest_ShouldLeaveOutWhoIsRelatedDismissedHiddenOrGone(t *testing.T) {
	ctx, f := context.Background(), newFinderFixture(t)
	names := []string{"me", "friend", "in", "out", "blocked", "blocker", "banned", "gone", "off", "crossed", "stays"}
	for _, name := range names {
		f.person(name, "")
	}
	f.server("s", names...)
	f.relate("me", "friend", "accepted")
	f.relate("in", "me", "pending")
	f.relate("me", "out", "pending")
	f.relate("me", "blocked", "blocked")
	f.relate("blocker", "me", "blocked")
	f.exec(`UPDATE users SET is_platform_banned = 1 WHERE id = 'banned'`)
	f.exec(`UPDATE users SET deleted_at = CURRENT_TIMESTAMP WHERE id = 'gone'`)
	f.exec(`UPDATE users SET can_be_suggested = 0 WHERE id = 'off'`)
	// Twice, as from two devices; and ids that are nobody's or one's own.
	for _, id := range []string{"crossed", "crossed", "nobody", "me"} {
		if err := f.repo.Dismiss(ctx, "me", id); err != nil {
			t.Fatalf("dismiss %s: %v", id, err)
		}
	}

	if got := f.suggested(); got != "stays" {
		t.Fatalf("suggested %q, want only stays", got)
	}
	others, err := f.repo.Suggest(ctx, "crossed", 20)
	if err != nil || !slices.ContainsFunc(others, func(s models.FriendSuggestion) bool { return s.UserID == "me" }) {
		t.Fatalf("a cross held for the other side too: %+v, %v", others, err)
	}
	// The cross is about suggestions; looking for the person still works.
	if got := f.found("crossed"); got != "crossed" {
		t.Fatalf("a dismissed person is not found: %q", got)
	}
}

func TestFriendFinderSuggest_ShouldIgnoreBigDeletedServersAndMutualFriendsWhoAreGone(t *testing.T) {
	f := newFinderFixture(t)
	members := func(prefix string, n int) []string {
		names := []string{"me"}
		for i := range n - 1 {
			names = append(names, fmt.Sprintf("%s%d", prefix, i))
			f.person(names[len(names)-1], "")
		}
		return names
	}
	f.person("me", "")
	f.server("big", members("big", 101)...)
	if got := f.suggested(); got != "" {
		t.Fatalf("a server of 101 gave %q", got)
	}
	f.exec(`DELETE FROM server_members WHERE user_id = 'big0'`)
	if got := len(f.suggest()); got != 20 {
		t.Fatalf("a server of 100 gave %d, want the 20 at most", got)
	}
	f.exec(`UPDATE servers SET deleted_at = CURRENT_TIMESTAMP`)
	if got := f.suggested(); got != "" {
		t.Fatalf("a deleted server gave %q", got)
	}

	f.person("goner", "")
	f.person("other", "")
	f.relate("me", "goner", "accepted")
	f.relate("goner", "other", "accepted")
	if got := f.suggested(); got != "other" {
		t.Fatalf("suggested %q, want other", got)
	}
	f.exec(`UPDATE users SET deleted_at = CURRENT_TIMESTAMP WHERE id = 'goner'`)
	if got := f.suggested(); got != "" {
		t.Fatalf("a deleted account still counts as a mutual friend: %q", got)
	}
}

func TestFriendship_DeleteShouldOnlyTakeWhatWasRead(t *testing.T) {
	ctx, f := context.Background(), newFinderFixture(t)
	repo := NewSQLiteFriendshipRepo(f.DB)
	f.person("me", "")
	f.person("you", "")
	f.relate("you", "me", "pending")
	read, err := repo.GetByPair(ctx, "me", "you")
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.UpdateStatus(ctx, read.ID, models.FriendshipStatusAccepted); err != nil {
		t.Fatal(err)
	}

	for name, remove := range map[string]func(context.Context, *models.Friendship) error{"delete": repo.Delete, "delete and dismiss": repo.DeleteAndDismiss} {
		if err := remove(ctx, read); err == nil {
			t.Errorf("%s of a request took the friendship it had become", name)
		}
	}
	var rows, dismissed int
	if err := f.DB.QueryRow(`SELECT (SELECT COUNT(*) FROM friendships), (SELECT COUNT(*) FROM friend_suggestion_dismissals)`).Scan(&rows, &dismissed); err != nil {
		t.Fatal(err)
	}
	if rows != 1 || dismissed != 0 {
		t.Fatalf("%d friendships and %d dismissals, want 1 and 0", rows, dismissed)
	}
}

func TestHardDeleteUser_ShouldClearDismissalsBothWaysAndResetTheSetting(t *testing.T) {
	ctx, f := context.Background(), newFinderFixture(t)
	for _, name := range []string{"me", "gone", "other"} {
		f.person(name, "")
	}
	for _, pair := range [][2]string{{"me", "gone"}, {"gone", "me"}, {"me", "other"}} {
		if err := f.repo.Dismiss(ctx, pair[0], pair[1]); err != nil {
			t.Fatal(err)
		}
	}
	f.exec(`UPDATE users SET can_be_suggested = 0 WHERE id = 'gone'`)

	if _, err := NewSQLiteUserRepo(f.DB).HardDeleteUser(ctx, "gone", false); err != nil {
		t.Fatal(err)
	}

	var left string
	var setting bool
	if err := f.DB.QueryRow(`SELECT group_concat(user_id || '>' || dismissed_id), (SELECT can_be_suggested FROM users WHERE id = 'gone') FROM friend_suggestion_dismissals`).Scan(&left, &setting); err != nil {
		t.Fatal(err)
	}
	if left != "me>other" || !setting {
		t.Fatalf("left %q, setting %v", left, setting)
	}
}

// A search runs on every pause in typing, so both must stay quick on far more people than there are.
func TestFriendFinder_ShouldStayQuickWithManyPeople(t *testing.T) {
	f := newFinderFixture(t)
	f.person("me", "")
	f.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
		INSERT INTO users (id, username, display_name, password_hash) SELECT 'p' || i, 'person' || i, 'Ali Veli ' || i, 'x' FROM n`)
	f.server("huge", "me")
	f.exec(`INSERT INTO server_members (server_id, user_id) SELECT 'huge', id FROM users WHERE id <> 'me'`)
	for s := range 50 {
		id := fmt.Sprintf("small%d", s)
		f.server(id, "me")
		f.exec(`INSERT INTO server_members (server_id, user_id) SELECT ?1, id FROM users WHERE rowid BETWEEN ?2 * 90 + 10 AND ?2 * 90 + 98`, id, s)
	}
	f.exec(`INSERT INTO friendships (id, user_id, friend_id, status)
		SELECT 'mine' || id, 'me', id, 'accepted' FROM users WHERE id <> 'me' LIMIT 500`)
	f.exec(`INSERT OR IGNORE INTO friendships (id, user_id, friend_id, status)
		SELECT a.friend_id || '-' || b.id, a.friend_id, b.id, 'accepted' FROM friendships a JOIN users b ON b.rowid % 10 = 3 AND b.id NOT IN ('me', a.friend_id)
		WHERE a.user_id = 'me'`)

	timed := func(what string, run func() int) {
		start := time.Now()
		n := run()
		took := time.Since(start)
		t.Logf("%s: %d in %v", what, n, took)
		if n == 0 || took > 2*time.Second {
			t.Errorf("%s: %d in %v", what, n, took)
		}
	}
	timed("search everybody", func() int { return len(f.search("al")) })
	timed("search a few", func() int { return len(f.search("person499")) })
	timed("suggest", func() int { return len(f.suggest()) })
}
