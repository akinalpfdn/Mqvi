package services

import (
	"context"
	"errors"
	"log"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/ws"
)

// ConversationNotifier tells the readers of conversations that their messages changed in bulk. A ban can delete
// thousands of messages: one hint per conversation goes out, not one event per message.
type ConversationNotifier interface {
	ConversationsChanged(changed models.ChangedConversations)
}

// dmChannelGetter reads a DM's participants.
type dmChannelGetter interface {
	GetChannelByID(ctx context.Context, id string) (*models.DMChannel, error)
}

type conversationNotifier struct {
	hub      ws.BroadcastAndOnline
	channels channelServerGetter
	perms    ChannelAudienceFilter
	dms      dmChannelGetter
}

func NewConversationNotifier(
	hub ws.BroadcastAndOnline,
	channels channelServerGetter,
	perms ChannelAudienceFilter,
	dms dmChannelGetter,
) ConversationNotifier {
	return &conversationNotifier{hub: hub, channels: channels, perms: perms, dms: dms}
}

// ConversationsChanged takes no context on purpose: the changes are committed, and who asked for them may be gone.
func (n *conversationNotifier) ConversationsChanged(changed models.ChangedConversations) {
	for _, c := range changed.Channels {
		n.hub.BroadcastToUsers(readersOf(n.channels, n.hub, n.perms, c.ConversationID), ws.Event{
			Op:   ws.OpConversationChanged,
			Data: map[string]any{"channel_id": c.ConversationID, "change_seq": c.ChangeSeq},
		})
	}
	for _, c := range changed.DMs {
		dm, err := n.dms.GetChannelByID(context.Background(), c.ConversationID)
		if err != nil {
			if !errors.Is(err, pkg.ErrNotFound) {
				log.Printf("[ws] participants of dm=%s: %v (hint withheld)", c.ConversationID, err)
			}
			continue
		}
		n.hub.BroadcastToUsers([]string{dm.User1ID, dm.User2ID}, ws.Event{
			Op:   ws.OpConversationChanged,
			Data: map[string]any{"dm_channel_id": c.ConversationID, "change_seq": c.ChangeSeq},
		})
	}
}
