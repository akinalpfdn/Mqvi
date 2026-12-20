package repository

import (
	"context"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

// Against the real migrations: what matters is which rows survive which deletes, and that a partial
// change leaves the other flag alone. A mocked repository would assert neither.

func voiceModerationFixture(t *testing.T) (*dbtest.Fixture, VoiceModerationRepository, string, string, string) {
	t.Helper()
	f := dbtest.New(t)
	moderator := f.User("")
	serverID := f.Server(dbtest.ServerSeed{OwnerID: moderator})
	member := f.User("")
	f.ExecWithoutForeignKeys(`INSERT INTO server_members (server_id, user_id) VALUES (?, ?)`, serverID, member)
	return f, NewSQLiteVoiceModerationRepo(f.DB), serverID, member, moderator
}

func TestVoiceModeration_Set(t *testing.T) {
	yes, no := dbtest.Ptr(true), dbtest.Ptr(false)
	tests := []struct {
		name  string
		steps []models.VoiceModerationChange
		want  models.VoiceModeration
	}{
		{"should store a mute", []models.VoiceModerationChange{{ServerMuted: yes}}, models.VoiceModeration{ServerMuted: true}},
		{"should store a deafen", []models.VoiceModerationChange{{ServerDeafened: yes}}, models.VoiceModeration{ServerDeafened: true}},
		{"should keep the deafen when only the mute changes", []models.VoiceModerationChange{{ServerMuted: yes, ServerDeafened: yes}, {ServerMuted: no}}, models.VoiceModeration{ServerDeafened: true}},
		{"should keep the mute when only the deafen changes", []models.VoiceModerationChange{{ServerMuted: yes}, {ServerDeafened: yes}}, models.VoiceModeration{ServerMuted: true, ServerDeafened: true}},
		{"should leave nothing when both are lifted", []models.VoiceModerationChange{{ServerMuted: yes, ServerDeafened: yes}, {ServerMuted: no, ServerDeafened: no}}, models.VoiceModeration{}},
		{"should leave nothing when lifting what was never set", []models.VoiceModerationChange{{ServerMuted: no}}, models.VoiceModeration{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// Arrange
			ctx := context.Background()
			f, repo, serverID, member, moderator := voiceModerationFixture(t)

			// Act
			var last models.VoiceModeration
			for _, step := range tt.steps {
				got, err := repo.Set(ctx, serverID, member, moderator, step)
				if err != nil {
					t.Fatalf("Set: %v", err)
				}
				last = got
			}

			// Assert: the returned row, the stored row, and no empty row left behind.
			if last != tt.want {
				t.Fatalf("Set returned %+v, want %+v", last, tt.want)
			}
			stored, err := repo.Get(ctx, serverID, member)
			if err != nil {
				t.Fatalf("Get: %v", err)
			}
			if stored != tt.want {
				t.Fatalf("stored %+v, want %+v", stored, tt.want)
			}
			var rows int
			if err := f.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM voice_moderation WHERE server_id = ? AND user_id = ?`, serverID, member).Scan(&rows); err != nil {
				t.Fatalf("count: %v", err)
			}
			if wantRows := map[bool]int{true: 1, false: 0}[tt.want.Any()]; rows != wantRows {
				t.Fatalf("%d rows, want %d", rows, wantRows)
			}
		})
	}
}

func TestVoiceModeration_ShouldRecordWhoSetIt(t *testing.T) {
	ctx := context.Background()
	f, repo, serverID, member, moderator := voiceModerationFixture(t)

	if _, err := repo.Set(ctx, serverID, member, moderator, models.VoiceModerationChange{ServerMuted: dbtest.Ptr(true)}); err != nil {
		t.Fatalf("Set: %v", err)
	}

	var by string
	if err := f.DB.QueryRowContext(ctx, `SELECT updated_by FROM voice_moderation WHERE server_id = ? AND user_id = ?`, serverID, member).Scan(&by); err != nil {
		t.Fatalf("read updated_by: %v", err)
	}
	if by != moderator {
		t.Fatalf("updated_by %q, want %q", by, moderator)
	}
}

// The reason for the table: leaving the server, or being kicked, and rejoining through an invite
// must not shed a mute.
func TestVoiceModeration_ShouldSurviveLeavingTheServer(t *testing.T) {
	ctx := context.Background()
	f, repo, serverID, member, moderator := voiceModerationFixture(t)
	if _, err := repo.Set(ctx, serverID, member, moderator, models.VoiceModerationChange{ServerMuted: dbtest.Ptr(true)}); err != nil {
		t.Fatalf("Set: %v", err)
	}

	if err := NewSQLiteServerRepo(f.DB).RemoveMember(ctx, serverID, member); err != nil {
		t.Fatalf("RemoveMember: %v", err)
	}
	f.ExecWithoutForeignKeys(`INSERT INTO server_members (server_id, user_id) VALUES (?, ?)`, serverID, member)

	got, err := repo.Get(ctx, serverID, member)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if !got.ServerMuted {
		t.Fatal("the mute was shed by leaving and rejoining the server")
	}
}

// The users row stays as a tombstone, so the FK cascade never fires; HardDeleteUser deletes by hand.
func TestVoiceModeration_ShouldBeRemovedWithTheAccount(t *testing.T) {
	ctx := context.Background()
	f, repo, serverID, member, moderator := voiceModerationFixture(t)
	if _, err := repo.Set(ctx, serverID, member, moderator, models.VoiceModerationChange{ServerDeafened: dbtest.Ptr(true)}); err != nil {
		t.Fatalf("Set: %v", err)
	}

	if _, err := NewSQLiteUserRepo(f.DB).HardDeleteUser(ctx, member, false); err != nil {
		t.Fatalf("HardDeleteUser: %v", err)
	}

	var rows int
	if err := f.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM voice_moderation WHERE user_id = ?`, member).Scan(&rows); err != nil {
		t.Fatalf("count: %v", err)
	}
	if rows != 0 {
		t.Fatal("voice moderation survived the account's hard delete")
	}
}

// A moderator's own deletion must not fail on the rows they set (the residual-reference check), nor
// lift the mutes they placed on others.
func TestVoiceModeration_ShouldKeepTheFlagsWhenTheModeratorsAccountIsDeleted(t *testing.T) {
	ctx := context.Background()
	f, repo, serverID, member, _ := voiceModerationFixture(t)
	moderator := f.User("")
	if _, err := repo.Set(ctx, serverID, member, moderator, models.VoiceModerationChange{ServerMuted: dbtest.Ptr(true)}); err != nil {
		t.Fatalf("Set: %v", err)
	}

	if _, err := NewSQLiteUserRepo(f.DB).HardDeleteUser(ctx, moderator, false); err != nil {
		t.Fatalf("HardDeleteUser of the moderator: %v", err)
	}

	got, err := repo.Get(ctx, serverID, member)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if !got.ServerMuted {
		t.Fatal("deleting the moderator's account lifted the mute they set")
	}
	var by *string
	if err := f.DB.QueryRowContext(ctx, `SELECT updated_by FROM voice_moderation WHERE server_id = ? AND user_id = ?`, serverID, member).Scan(&by); err != nil {
		t.Fatalf("read updated_by: %v", err)
	}
	if by != nil {
		t.Fatalf("updated_by still names the deleted moderator: %q", *by)
	}
}

func TestVoiceModeration_ShouldBeRemovedWithTheServer(t *testing.T) {
	ctx := context.Background()
	f, repo, serverID, member, moderator := voiceModerationFixture(t)
	if _, err := repo.Set(ctx, serverID, member, moderator, models.VoiceModerationChange{ServerMuted: dbtest.Ptr(true)}); err != nil {
		t.Fatalf("Set: %v", err)
	}

	if err := NewSQLiteServerRepo(f.DB).Delete(ctx, serverID); err != nil {
		t.Fatalf("delete server: %v", err)
	}

	var rows int
	if err := f.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM voice_moderation WHERE server_id = ?`, serverID).Scan(&rows); err != nil {
		t.Fatalf("count: %v", err)
	}
	if rows != 0 {
		t.Fatal("voice moderation survived the server's deletion")
	}
}

func TestVoiceModeration_ListByServer_ShouldReturnOnlyThatServersFlaggedCurrentMembers(t *testing.T) {
	ctx := context.Background()
	f, repo, serverID, member, moderator := voiceModerationFixture(t)
	other := f.Server(dbtest.ServerSeed{OwnerID: moderator})
	lifted := f.User("")
	departed := f.User("") // muted, then left: the row stays for their return, but is not listed
	f.ExecWithoutForeignKeys(`INSERT INTO server_members (server_id, user_id) VALUES (?, ?)`, serverID, lifted)
	set := func(server, user string, change models.VoiceModerationChange) {
		t.Helper()
		if _, err := repo.Set(ctx, server, user, moderator, change); err != nil {
			t.Fatalf("Set: %v", err)
		}
	}
	set(serverID, member, models.VoiceModerationChange{ServerMuted: dbtest.Ptr(true)})
	set(serverID, lifted, models.VoiceModerationChange{ServerMuted: dbtest.Ptr(true)})
	set(serverID, lifted, models.VoiceModerationChange{ServerMuted: dbtest.Ptr(false)})
	set(other, member, models.VoiceModerationChange{ServerDeafened: dbtest.Ptr(true)})
	set(serverID, departed, models.VoiceModerationChange{ServerMuted: dbtest.Ptr(true)})

	got, err := repo.ListByServer(ctx, serverID)
	if err != nil {
		t.Fatalf("ListByServer: %v", err)
	}

	want := map[string]models.VoiceModeration{member: {ServerMuted: true}}
	if len(got) != len(want) || got[member] != want[member] {
		t.Fatalf("got %+v, want %+v", got, want)
	}
}
