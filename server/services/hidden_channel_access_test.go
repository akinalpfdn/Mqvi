package services

import (
	"context"
	"errors"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/fileacl"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

// An admin hides a channel by denying ViewChannel alone; ReadMessages and SendMessages stay granted by the role. Whoever
// still knows the channel's id must get nothing out of it and nothing into it.
func TestHiddenChannel_IsClosedToWhoeverCannotSeeIt(t *testing.T) {
	w := seedBatchWorld(t, 0)
	ctx := context.Background()
	hidden, visible := w.channels[0], w.channels[1]
	if _, err := w.f.DB.Exec(`UPDATE roles SET permissions = permissions | ? WHERE id IN ('everyone', 'staff')`, models.PermSendMessages); err != nil {
		t.Fatal(err)
	}
	perms := w.service(nil, nil, nil)
	messageRepo, users := repository.NewSQLiteMessageRepo(w.f.DB), repository.NewSQLiteUserRepo(w.f.DB)
	messages := NewMessageService(
		messageRepo, repository.NewSQLiteAttachmentRepo(w.f.DB), repository.NewSQLiteChannelRepo(w.f.DB), users,
		repository.NewSQLiteMentionRepo(w.f.DB), repository.NewSQLiteRoleMentionRepo(w.f.DB), repository.NewSQLiteRoleRepo(w.f.DB),
		repository.NewSQLiteReactionRepo(w.f.DB), &testutil.MockBroadcastAndOnline{}, perms,
		&testutil.MockFileURLSigner{}, &testutil.MockFileDeleter{}, &testutil.MockStorageService{}, stubServerEncryption{},
	)
	files := fileacl.NewChecker(perms, nil, messageRepo, nil, nil, nil, nil)
	written := func(userID, channelID string) string {
		return w.f.Message(dbtest.MessageSeed{ChannelID: channelID, UserID: userID, Content: ptr("written")})
	}

	actions := []struct {
		name string
		do   func(userID, channelID string) error
		want error
	}{
		{"read the history", func(userID, channelID string) error {
			_, err := messages.GetByChannelID(ctx, channelID, userID, "", 50)
			return err
		}, pkg.ErrForbidden},
		{"send", func(userID, channelID string) error {
			_, _, err := messages.Create(ctx, channelID, userID, &models.CreateMessageRequest{Content: "hi"}, nil)
			return err
		}, pkg.ErrForbidden},
		{"send with a file", func(userID, channelID string) error {
			stored := false
			_, _, err := messages.Create(ctx, channelID, userID, &models.CreateMessageRequest{HasFiles: true},
				func(context.Context, string) ([]models.Attachment, error) {
					stored = true
					return []models.Attachment{{Filename: "a", FileURL: "/a"}}, nil
				})
			if err != nil && stored {
				t.Error("the file was stored for a send that is refused")
			}
			return err
		}, pkg.ErrForbidden},
		{"edit an own message", func(userID, channelID string) error {
			_, err := messages.Update(ctx, w.server, written(userID, channelID), userID, &models.UpdateMessageRequest{Content: "new"})
			return err
		}, pkg.ErrForbidden},
		{"open a file", func(userID, channelID string) error {
			return files.Check(ctx, &models.User{ID: userID}, "/api/files/messages/"+written("admin", channelID)+"/a.png")
		}, fileacl.ErrAccessDenied},
		{"report a message", func(userID, channelID string) error {
			reports := NewReportService(&stubReportRepo{}, nil, users, nil, nil, messageRepo, nil, nil, perms, nil, nil, nil)
			_, err := reports.CreateReport(ctx, userID, "muted", &models.CreateReportRequest{
				Reason: "harassment", Description: "long enough text", MessageID: written("muted", channelID),
			})
			return err
		}, pkg.ErrNotFound},
	}
	for _, action := range actions {
		t.Run(action.name, func(t *testing.T) {
			for _, who := range []struct {
				user, channel string
				allowed       bool
			}{
				{"everyone-only", hidden, false},
				{"everyone-only", visible, true},
				{"staff-too", hidden, true},
				{"admin", hidden, true},
			} {
				err := action.do(who.user, who.channel)
				if who.allowed && err != nil {
					t.Errorf("%s in %s was refused: %v", who.user, who.channel, err)
				}
				if !who.allowed && !errors.Is(err, action.want) {
					t.Errorf("%s got into the hidden channel: %v, want %v", who.user, err, action.want)
				}
			}
		})
	}
}
