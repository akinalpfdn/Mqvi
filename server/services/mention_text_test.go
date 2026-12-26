package services

import (
	"context"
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
	excerpt := "<@reporter> <@&r1> <@nobody> <@&gone> <@repor…"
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
	if want := "@" + user.Username + " @Crew @unknown-user @unknown-role …"; *list[0].MessageExcerpt != want {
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
