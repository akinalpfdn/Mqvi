package services

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

func TestReportListShouldNameWhoTheReportedMessageMentions(t *testing.T) {
	ctx, f := context.Background(), dbtest.New(t)
	reporter, reported := f.User("reporter"), f.User("reported")
	server := f.Server(dbtest.ServerSeed{})
	f.ExecWithoutForeignKeys(`INSERT INTO roles (id, server_id, name, color, position, permissions, is_default, is_owner, mentionable)
		VALUES ('r1', ?, 'Crew', '#fff', 1, 0, 0, 0, 1)`, server)
	reports := repository.NewSQLiteReportRepo(f.DB)
	excerpt := "<@reporter> <@&r1> <@nobody> <@&gone>"
	if err := reports.Create(ctx, &models.Report{ID: "rep1", ReporterID: reporter, ReportedUserID: reported, Reason: "spam", Description: "unwanted",
		MessageExcerpt: &excerpt}); err != nil {
		t.Fatal(err)
	}
	users := repository.NewSQLiteUserRepo(f.DB)
	svc := NewReportService(reports, nil, users, nil, repository.NewSQLiteRoleRepo(f.DB), nil, nil, nil, nil, nil, rosterSigner{}, nil)

	list, _, err := svc.ListReports(ctx, "", 10, 0)

	if err != nil || len(list) != 1 {
		t.Fatalf("list %v, %v", list, err)
	}
	user, err := users.GetByID(ctx, reporter)
	if err != nil {
		t.Fatal(err)
	}
	if want := "@" + user.Username + " @Crew @unknown-user @unknown-role"; *list[0].MessageExcerpt != want {
		t.Fatalf("excerpt %q, want %q", *list[0].MessageExcerpt, want)
	}
	stored, err := reports.GetByID(ctx, list[0].ID)
	if err != nil || *stored.MessageExcerpt != excerpt {
		t.Fatalf("the stored evidence changed (%v)", err)
	}
}

// Only the two people of the conversation are named: an id pasted into a DM must not reveal whose it is.
func TestNotifyDM_ShouldNameTheTwoPeopleInsteadOfTheirIDs(t *testing.T) {
	s, fcm, _ := opsPushService(testPushConfig(0))

	s.NotifyDM("rcv", "Alice", "<@rcv> <@alice> <@stranger>", false, "c1", "alice", "m1")

	<-fcm.sent
	fcm.mu.Lock()
	defer fcm.mu.Unlock()
	if want := "@rcv @alice @unknown-user"; fcm.body != want {
		t.Fatalf("body %q, want %q", fcm.body, want)
	}
}

func TestNotifyDM_ShouldNotShowAGifsAddress(t *testing.T) {
	s, fcm, _ := opsPushService(testPushConfig(0))

	s.NotifyDM("rcv", "Alice", "https://static.klipy.com/ii/abc/cat.gif", false, "c1", "alice", "m1")

	<-fcm.sent
	fcm.mu.Lock()
	defer fcm.mu.Unlock()
	if fcm.body != "GIF" {
		t.Fatalf("body %q, want GIF", fcm.body)
	}
}

type userLookups struct {
	repository.UserRepository
	lookups int
}

func (c *userLookups) GetByID(ctx context.Context, id string) (*models.User, error) {
	c.lookups++
	return c.UserRepository.GetByID(ctx, id)
}

type roleLookups struct {
	repository.RoleRepository
	lookups int
}

func (c *roleLookups) GetByID(ctx context.Context, id string) (*models.Role, error) {
	c.lookups++
	return c.RoleRepository.GetByID(ctx, id)
}

// A message can hold a hundred made-up ids, and the list a hundred such messages.
func TestReportListShouldNotAskOnceForEveryMention(t *testing.T) {
	ctx, f := context.Background(), dbtest.New(t)
	reporter, reported := f.User("reporter"), f.User("reported")
	reports := repository.NewSQLiteReportRepo(f.DB)
	for i := range 3 {
		var text strings.Builder
		for n := range 40 {
			fmt.Fprintf(&text, "<@x%d><@&y%d>", n, n)
		}
		excerpt := text.String() + "<@reporter>"
		if err := reports.Create(ctx, &models.Report{ID: fmt.Sprint("rep", i), ReporterID: reporter, ReportedUserID: reported, Reason: "spam",
			Description: "unwanted", MessageExcerpt: &excerpt}); err != nil {
			t.Fatal(err)
		}
	}
	users := &userLookups{UserRepository: repository.NewSQLiteUserRepo(f.DB)}
	roles := &roleLookups{RoleRepository: repository.NewSQLiteRoleRepo(f.DB)}
	svc := NewReportService(reports, nil, users, nil, roles, nil, nil, nil, nil, nil, rosterSigner{}, nil)

	if _, _, err := svc.ListReports(ctx, "", 100, 0); err != nil {
		t.Fatal(err)
	}

	if users.lookups+roles.lookups != 0 {
		t.Fatalf("looked up %d users and %d roles one by one", users.lookups, roles.lookups)
	}
}

type countingPushUsers struct {
	fakeUsers
	mu      sync.Mutex
	lookups int
}

func (c *countingPushUsers) GetByID(ctx context.Context, id string) (*models.User, error) {
	c.mu.Lock()
	c.lookups++
	c.mu.Unlock()
	return c.fakeUsers.GetByID(ctx, id)
}

func TestNotifyDM_ShouldLookUpAMentionedPersonOnce(t *testing.T) {
	lookups := func(text string) int {
		fcm, users := &recordingFCM{sent: make(chan struct{}, 1)}, &countingPushUsers{}
		repo := &fakeTokenRepo{tokens: []models.PushToken{{Token: "android-1", TokenType: models.PushTokenTypeFCM, Platform: "android"}}}
		s := NewPushService(fcm, disabledAPNs{}, repo, users, fakePresence{online: false}, &fakeReads{asked: make(chan struct{}, 4)}, testPushConfig(0), nil, nil)
		s.NotifyDM("rcv", "Alice", text, false, "c1", "alice", "m1")
		<-fcm.sent
		users.mu.Lock()
		defer users.mu.Unlock()
		return users.lookups
	}

	if once, often := lookups("<@rcv>"), lookups(strings.Repeat("<@rcv>", 100)); often != once {
		t.Fatalf("%d lookups for a hundred mentions of one person, %d for one", often, once)
	}
}

// A cut excerpt can end inside a mention, whichever way it was cut. Text that only looks like one is the writer's own.
func TestReportListShouldNotShowHalfAMention(t *testing.T) {
	long := strings.Repeat("a", models.MaxReportExcerptLength-4)
	for name, tc := range map[string]struct{ stored, want string }{
		"cut in the database":  {long + "<@ab", long + "…"},
		"cut with an ellipsis": {long + "<@ab…", long + "…"},
		"cut at the bracket":   {long + "bbb<", long + "bbb…"},
		"cut in a role":        {long + "<@&a", long + "…"},
		"cut elsewhere":        {long + "bbbb", long + "bbbb"},
		"short and whole":      {"press <@", "press <@"},
	} {
		t.Run(name, func(t *testing.T) {
			ctx, f := context.Background(), dbtest.New(t)
			reporter, reported := f.User("reporter"), f.User("reported")
			reports := repository.NewSQLiteReportRepo(f.DB)
			if err := reports.Create(ctx, &models.Report{ID: "rep1", ReporterID: reporter, ReportedUserID: reported, Reason: "spam",
				Description: "unwanted", MessageExcerpt: &tc.stored}); err != nil {
				t.Fatal(err)
			}
			svc := NewReportService(reports, nil, repository.NewSQLiteUserRepo(f.DB), nil, repository.NewSQLiteRoleRepo(f.DB), nil, nil, nil, nil, nil, rosterSigner{}, nil)

			list, _, err := svc.ListReports(ctx, "", 10, 0)

			if err != nil || *list[0].MessageExcerpt != tc.want {
				t.Fatalf("shown %q (%v), want %q", *list[0].MessageExcerpt, err, tc.want)
			}
		})
	}
}

func TestPlainText_ShouldNameAGifInsteadOfItsAddress(t *testing.T) {
	nobody := func(string) string { return "" }
	const gif = "https://static.klipy.com/ii/abc/00/12/cat.gif"
	for text, want := range map[string]string{
		gif:                           "GIF",
		"  " + gif + "\n":             "GIF",
		"look " + gif:                 "look " + gif,
		"https://example.com/cat.gif": "https://example.com/cat.gif",
		"hi <@a1>":                    "hi @unknown-user",
	} {
		if got := plainText(text, nobody, nobody); got != want {
			t.Errorf("%q reads %q, want %q", text, got, want)
		}
	}
}
