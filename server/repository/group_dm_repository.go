package repository

import (
	"context"

	"github.com/akinalp/mqvi/models"
)

// GroupDMRepository reads one authorized roster in a single snapshot.
type GroupDMRepository interface {
	ForMember(ctx context.Context, groupID, userID string) (*models.GroupDM, error)
}

// GroupDMWriter is bound to the caller's transaction. The service checks
// roles and writes all members before committing.
type GroupDMWriter interface {
	GroupDMRepository
	ReserveCreation(ctx context.Context, creatorID, nonce string) (existingID string, err error)
	Create(ctx context.Context, groupID, ownerID, name, nonce string) error
	LockRoster(ctx context.Context, groupID string) error
	AddFriend(ctx context.Context, groupID, actorID, friendID string) error
	SetAdmin(ctx context.Context, groupID, memberID string, admin bool) error
	Transfer(ctx context.Context, groupID, ownerID string) error
	Remove(ctx context.Context, groupID, memberID string) error
	AdvanceRevision(ctx context.Context, groupID string) error
}
