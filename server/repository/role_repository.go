package repository

import (
	"context"

	"github.com/akinalp/mqvi/models"
)

// RoleRepository defines data access for roles. All list operations are server-scoped.
type RoleRepository interface {
	// ─── Read ───
	GetByID(ctx context.Context, id string) (*models.Role, error)
	// GetNames returns the names of the given roles. An id no role has is absent.
	GetNames(ctx context.Context, ids []string) (map[string]string, error)
	GetAllByServer(ctx context.Context, serverID string) ([]models.Role, error)
	GetDefaultByServer(ctx context.Context, serverID string) (*models.Role, error)
	GetByUserIDAndServer(ctx context.Context, userID, serverID string) ([]models.Role, error)
	// GetByServerGroupedByUser returns every role assignment in one server, keyed by user.
	// One query for a whole roster, instead of GetByUserIDAndServer per member.
	GetByServerGroupedByUser(ctx context.Context, serverID string) (map[string][]models.Role, error)
	// GetByUsersAndServer is GetByServerGroupedByUser narrowed to the given users. A user with no
	// roles in the server is absent from the map.
	GetByUsersAndServer(ctx context.Context, serverID string, userIDs []string) (map[string][]models.Role, error)
	GetMaxPosition(ctx context.Context, serverID string) (int, error)

	// ─── Write ───
	Create(ctx context.Context, role *models.Role) error
	// Update writes only what the change carries and returns the row as stored.
	Update(ctx context.Context, roleID string, change *models.UpdateRoleRequest) (*models.Role, error)
	Delete(ctx context.Context, id string) error

	// UpdatePositions atomically updates position values for multiple roles.
	UpdatePositions(ctx context.Context, items []models.PositionUpdate) error

	// ─── User-Role mapping ───
	AssignToUser(ctx context.Context, userID, roleID, serverID string) error
	RemoveFromUser(ctx context.Context, userID, roleID string) error
}
