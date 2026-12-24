package services

import (
	"context"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

// ServerOnlineLister lists the online members of a server. Implemented by the WS hub.
type ServerOnlineLister interface {
	GetOnlineUserIDsForServer(serverID string) []string
}

// ChannelAudienceFilter keeps the users who hold a permission in a channel: one read for any number
// of users, never the permission cache. Implemented by channelPermService.
type ChannelAudienceFilter interface {
	FilterUsersWithPermission(ctx context.Context, channelID string, userIDs []string, required models.Permission) ([]string, error)
}

// ChannelPermAudienceResolver is a single-user permission check plus the batched audience filter:
// what a service needs that both gates an action and broadcasts its event.
type ChannelPermAudienceResolver interface {
	ChannelPermResolver
	ChannelAudienceFilter
}

// channelServerGetter reads a channel's server for its audience.
type channelServerGetter interface {
	GetByID(ctx context.Context, id string) (*models.Channel, error)
}

// A withheld event is only noticed by a client when the next one arrives, so a read that failed once is tried again.
const (
	audienceAttempts   = 3
	audienceRetryDelay = 50 * time.Millisecond
)

// readersOf is the audience of a message event: the channel's server's online members who hold
// ViewChannel and ReadMessages there. A channel that cannot be read withholds the event, logged —
// guessing whom to tell is how a hidden channel's messages leak.
func readersOf(channels channelServerGetter, online ServerOnlineLister, filter ChannelAudienceFilter, channelID string) []string {
	ctx := context.Background()
	return retriedAudience(ctx, channelID, func() ([]string, error) {
		channel, err := channels.GetByID(ctx, channelID)
		if err != nil {
			return nil, fmt.Errorf("channel not read: %w", err)
		}
		if channel == nil {
			return nil, fmt.Errorf("channel not read: %w", pkg.ErrNotFound)
		}
		return channelAudienceOrErr(ctx, online, filter, channel.ServerID, channelID, models.PermViewChannel|models.PermReadMessages)
	})
}

// channelAudience returns the server's online members whose effective permissions in channelID
// include every bit of required. It decides who receives an event, so a stale cached grant would be
// a leak; and one read per member made a single event cost thousands of queries on a large server.
// On an error nobody is told: an event withheld is safe, an event leaked is not.
func channelAudience(
	ctx context.Context,
	online ServerOnlineLister,
	filter ChannelAudienceFilter,
	serverID, channelID string,
	required models.Permission,
) []string {
	return retriedAudience(ctx, channelID, func() ([]string, error) {
		return channelAudienceOrErr(ctx, online, filter, serverID, channelID, required)
	})
}

// retriedAudience runs an audience read until it succeeds, at most audienceAttempts times; then nobody is told and the
// loss is logged. A deleted channel has no audience and is not asked for again.
func retriedAudience(ctx context.Context, channelID string, read func() ([]string, error)) []string {
	for attempt := 1; ; attempt++ {
		audience, err := read()
		if err == nil {
			return audience
		}
		if attempt == audienceAttempts || ctx.Err() != nil || errors.Is(err, pkg.ErrNotFound) {
			log.Printf("[ws] audience for channel=%s: %v (event withheld)", channelID, err)
			return nil
		}
		time.Sleep(audienceRetryDelay)
	}
}

// channelAudienceOrErr is channelAudience for a caller whose safe answer to a failed read is not
// "nobody".
func channelAudienceOrErr(
	ctx context.Context,
	online ServerOnlineLister,
	filter ChannelAudienceFilter,
	serverID, channelID string,
	required models.Permission,
) ([]string, error) {
	if online == nil || filter == nil {
		return nil, fmt.Errorf("audience for channel %s: no source", channelID)
	}
	users := online.GetOnlineUserIDsForServer(serverID)
	if len(users) == 0 {
		return nil, nil
	}
	audience, err := filter.FilterUsersWithPermission(ctx, channelID, users, required)
	if err != nil {
		return nil, fmt.Errorf("audience for channel %s: %w", channelID, err)
	}
	return audience, nil
}
