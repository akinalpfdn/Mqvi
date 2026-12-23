package services

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/ws"
)

type dmsByID map[string]*models.DMChannel

func (d dmsByID) GetChannelByID(_ context.Context, id string) (*models.DMChannel, error) {
	switch dm, ok := d[id]; {
	case !ok:
		return nil, pkg.ErrNotFound
	case dm == nil:
		return nil, errors.New("database is locked")
	default:
		return dm, nil
	}
}

// The hint names a conversation, so only those who may read it get one; what cannot be read is skipped, not fatal.
func TestConversationsChanged_TellsOnlyThoseWhoMayReadTheConversation(t *testing.T) {
	hub := &announceHub{}
	channels := &testutil.MockChannelRepo{GetByIDFn: func(_ context.Context, id string) (*models.Channel, error) {
		if id == "gone" {
			return nil, pkg.ErrNotFound
		}
		return &models.Channel{ID: id, ServerID: "s1"}, nil
	}}
	perms := &testutil.MockChannelPermResolver{
		FilterUsersWithPermissionFn: func(_ context.Context, _ string, _ []string, required models.Permission) ([]string, error) {
			if required != models.PermViewChannel|models.PermReadMessages {
				t.Errorf("asked who holds %b", required)
			}
			return []string{"alice"}, nil
		},
	}
	dms := dmsByID{"dm1": {ID: "dm1", User1ID: "bob", User2ID: "carol"}, "unreadable": nil}

	NewConversationNotifier(hub, channels, perms, dms).ConversationsChanged(models.ChangedConversations{
		Channels: []models.ConversationChange{{ConversationID: "gone", ChangeSeq: 1}, {ConversationID: "c1", ChangeSeq: 5}},
		DMs:      []models.ConversationChange{{ConversationID: "gone", ChangeSeq: 2}, {ConversationID: "unreadable", ChangeSeq: 3}, {ConversationID: "dm1", ChangeSeq: 7}},
	})

	var told []string
	for _, s := range hub.sent {
		told = append(told, s.userID+" "+asJSON(t, s.event.Data))
		if s.event.Op != ws.OpConversationChanged {
			t.Errorf("sent %s", s.event.Op)
		}
	}
	want := []string{
		`alice {"change_seq":5,"channel_id":"c1"}`, `bob {"change_seq":7,"dm_channel_id":"dm1"}`, `carol {"change_seq":7,"dm_channel_id":"dm1"}`,
	}
	if !slices.Equal(told, want) {
		t.Fatalf("told %v, want %v", told, want)
	}
}
