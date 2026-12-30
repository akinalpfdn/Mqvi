package services

import (
	"context"
	"log"

	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
)

// Relations puts what changes between two people in line with what they are told of it, and keeps the presence they
// share in step with what is stored. One for all services that make or end a friendship, a block or a conversation:
// with an order of their own, a late "you are friends" could follow the other's block.
type Relations struct {
	order   saveOrder
	friends repository.FriendshipRepository
	hub     ws.PresencePeerRegistrar
}

func NewRelations(friends repository.FriendshipRepository, hub ws.PresencePeerRegistrar) *Relations {
	return &Relations{friends: friends, hub: hub}
}

// begin waits for the turn to change something and tell of it; done ends it. The context outlives the request.
func (r *Relations) begin(ctx context.Context) (turn context.Context, done func()) {
	return r.order.begin(ctx)
}

// syncPresence brings the live connections of two people to what new ones would load. Called within the turn.
func (r *Relations) syncPresence(ctx context.Context, userA, userB string) {
	entitled, err := r.friends.SharePresence(ctx, userA, userB)
	if err != nil {
		// Withheld until the next connection, not leaked past a block.
		log.Printf("[friends] presence between %s and %s: %v", userA, userB, err)
	}
	if entitled {
		r.hub.AddPresencePeer(userA, userB)
	} else {
		r.hub.RemovePresencePeer(userA, userB)
	}
}
