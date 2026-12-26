package repository

import (
	"context"

	"github.com/akinalp/mqvi/models"
)

// LiveKitRepository defines data access for LiveKit SFU instances and server mappings.
type LiveKitRepository interface {
	Create(ctx context.Context, instance *models.LiveKitInstance) error
	GetByID(ctx context.Context, id string) (*models.LiveKitInstance, error)
	// GetByServerID returns the LiveKit instance linked to a server (JOIN on servers.livekit_instance_id).
	GetByServerID(ctx context.Context, serverID string) (*models.LiveKitInstance, error)
	// GetLeastLoadedPlatformInstance answers "may I register another server on this instance" —
	// the platform-managed instance with the fewest servers that is still under its max_servers cap.
	// Capacity is a hard filter here and the unit is right: the question really is about servers.
	GetLeastLoadedPlatformInstance(ctx context.Context) (*models.LiveKitInstance, error)
	// GetPlatformInstanceForRegion answers the different question "where should this call go".
	//
	// Region is absolute: a caller whose region has an instance is never sent elsewhere, however
	// loaded that instance is. Capacity only separates two instances within the same region, and it
	// cannot exile anybody — max_servers counts registered servers, which says nothing about how
	// many people an SFU is currently carrying, so it must never be the reason a call crosses an
	// ocean. An empty region reduces to plain least-loaded.
	GetPlatformInstanceForRegion(ctx context.Context, region string) (*models.LiveKitInstance, error)

	// Channel→instance bindings. Written when a channel claims an instance and deleted when it
	// empties, so the table only holds calls in progress. Persisted purely so a restart does not
	// forget where a running call lives and send the next joiner somewhere else.
	GetChannelBinding(ctx context.Context, channelID string) (string, error)
	SetChannelBinding(ctx context.Context, channelID, instanceID string) error
	// ClearChannelBinding removes the binding only if it still names instanceID, so a clear that
	// arrives after a fresh claim cannot erase it.
	ClearChannelBinding(ctx context.Context, channelID, instanceID string) error
	// CountChannelBindings counts the voice channels whose room is on this instance. Unrelated to
	// server_count: placement is per channel and by region, so an instance with no servers
	// registered against it can still be carrying calls.
	CountChannelBindings(ctx context.Context, instanceID string) (int, error)
	// The room name of a channel whose room was rotated (migration 104). GetChannelRoomName returns
	// pkg.ErrNotFound for a channel that never was; it uses the fixed name.
	GetChannelRoomName(ctx context.Context, channelID string) (string, error)
	SetChannelRoomName(ctx context.Context, channelID, roomName string) error
	IncrementServerCount(ctx context.Context, instanceID string) error
	DecrementServerCount(ctx context.Context, instanceID string) error
	// Update writes only what the change carries. The credentials in it are already encrypted.
	Update(ctx context.Context, instanceID string, change *models.UpdateLiveKitInstanceRequest) error
	Delete(ctx context.Context, id string) error
	ListPlatformInstances(ctx context.Context) ([]models.LiveKitInstance, error)
	// ListAllInstances returns all LiveKit instances (both platform-managed and self-hosted).
	// Used by webhook handler to verify HMAC signatures from any known instance.
	ListAllInstances(ctx context.Context) ([]models.LiveKitInstance, error)
	// MigrateServers moves all servers from one instance to another. Returns count of migrated servers.
	MigrateServers(ctx context.Context, fromInstanceID, toInstanceID string) (int64, error)
	// MigrateOneServer moves a single server to a new instance (adjusts server_count on both).
	MigrateOneServer(ctx context.Context, serverID, newInstanceID string) error
}
