// Package testutil provides hand-rolled mocks for testing services.
// Each mock stores function fields that tests override per-case.
package testutil

import (
	"context"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
)

// ─── UserRepository mock ───

type MockUserRepo struct {
	CreateFn                   func(ctx context.Context, user *models.User) error
	GetByIDFn                  func(ctx context.Context, id string) (*models.User, error)
	GetByUsernameFn            func(ctx context.Context, username string) (*models.User, error)
	GetAllFn                   func(ctx context.Context) ([]models.User, error)
	GetUsernamesFn             func(ctx context.Context, ids []string) (map[string]string, error)
	GetServerMembersFn         func(ctx context.Context, serverID string) ([]models.User, error)
	UpdateProfileFn            func(ctx context.Context, userID string, change *models.UpdateProfileRequest) (*models.User, error)
	UpdateStatusFn             func(ctx context.Context, userID string, status models.UserStatus) error
	UpdatePasswordFn           func(ctx context.Context, userID, oldPasswordHash, newPasswordHash string) (int, error)
	ResetPasswordWithTokenFn   func(ctx context.Context, userID, resetTokenID, newPasswordHash string) (int, error)
	UpdateEmailFn              func(ctx context.Context, userID string, email *string) error
	GetByEmailFn               func(ctx context.Context, email string) (*models.User, error)
	DeleteFn                   func(ctx context.Context, id string) error
	ListAdminUsersPagedFn      func(ctx context.Context, params models.AdminListPageParams, defaultQuotaBytes int64, activeVoiceUserIDs []string) (models.AdminUserListPage, error)
	UpdateLastVoiceActivityFn  func(ctx context.Context, userID string) error
	PlatformBanFn              func(ctx context.Context, userID, reason, bannedBy string) error
	PlatformUnbanFn            func(ctx context.Context, userID string) error
	IsEmailPlatformBannedFn    func(ctx context.Context, email string) (bool, error)
	DeleteAllMessagesByUserFn  func(ctx context.Context, userID string) (models.ChangedConversations, error)
	HardDeleteUserFn           func(ctx context.Context, userID string, byAdmin bool) (models.UserDeletion, error)
	SoftDeleteFn               func(ctx context.Context, userID string, byAdmin bool) error
	RestoreFn                  func(ctx context.Context, userID string) error
	ListSoftDeletedExpiredFn   func(ctx context.Context, ttlDays int) ([]models.User, error)
	SetPlatformAdminFn         func(ctx context.Context, userID string, isAdmin bool) error
	InsertPlatformBanFn        func(ctx context.Context, email, username, userID, reason, bannedBy string) error
	DeletePlatformBanFn        func(ctx context.Context, userID string) error
	IsUsernamePlatformBannedFn func(ctx context.Context, username string) (bool, error)
	IsPlatformBannedByUserIDFn func(ctx context.Context, userID string) (bool, error)
	GetActiveByIDFn            func(ctx context.Context, id string) (*models.User, error)
	GetActiveByUsernameFn      func(ctx context.Context, username string) (*models.User, error)
}

func (m *MockUserRepo) Create(ctx context.Context, user *models.User) error {
	if m.CreateFn != nil {
		return m.CreateFn(ctx, user)
	}
	return nil
}
func (m *MockUserRepo) GetByID(ctx context.Context, id string) (*models.User, error) {
	return m.GetByIDFn(ctx, id)
}
func (m *MockUserRepo) GetByUsername(ctx context.Context, username string) (*models.User, error) {
	return m.GetByUsernameFn(ctx, username)
}
func (m *MockUserRepo) GetAll(ctx context.Context) ([]models.User, error) {
	if m.GetAllFn != nil {
		return m.GetAllFn(ctx)
	}
	return nil, nil
}
func (m *MockUserRepo) GetUsernames(ctx context.Context, ids []string) (map[string]string, error) {
	if m.GetUsernamesFn != nil {
		return m.GetUsernamesFn(ctx, ids)
	}
	return nil, nil
}
func (m *MockUserRepo) GetServerMembers(ctx context.Context, serverID string) ([]models.User, error) {
	if m.GetServerMembersFn != nil {
		return m.GetServerMembersFn(ctx, serverID)
	}
	return nil, nil
}
func (m *MockUserRepo) UpdateProfile(ctx context.Context, userID string, change *models.UpdateProfileRequest) (*models.User, error) {
	if m.UpdateProfileFn != nil {
		return m.UpdateProfileFn(ctx, userID, change)
	}
	return nil, nil
}
func (m *MockUserRepo) UpdateStatus(ctx context.Context, userID string, status models.UserStatus) error {
	if m.UpdateStatusFn != nil {
		return m.UpdateStatusFn(ctx, userID, status)
	}
	return nil
}
func (m *MockUserRepo) UpdatePassword(ctx context.Context, userID, oldPasswordHash, newPasswordHash string) (int, error) {
	if m.UpdatePasswordFn != nil {
		return m.UpdatePasswordFn(ctx, userID, oldPasswordHash, newPasswordHash)
	}
	return 0, nil
}
func (m *MockUserRepo) ResetPasswordWithToken(ctx context.Context, userID, resetTokenID, newPasswordHash string) (int, error) {
	if m.ResetPasswordWithTokenFn != nil {
		return m.ResetPasswordWithTokenFn(ctx, userID, resetTokenID, newPasswordHash)
	}
	return 0, nil
}
func (m *MockUserRepo) UpdateEmail(ctx context.Context, userID string, email *string) error {
	if m.UpdateEmailFn != nil {
		return m.UpdateEmailFn(ctx, userID, email)
	}
	return nil
}
func (m *MockUserRepo) UpdateWallpaper(_ context.Context, _ string, _ *string) error {
	return nil
}
func (m *MockUserRepo) GetByEmail(ctx context.Context, email string) (*models.User, error) {
	if m.GetByEmailFn != nil {
		return m.GetByEmailFn(ctx, email)
	}
	return nil, nil
}
func (m *MockUserRepo) Delete(ctx context.Context, id string) error {
	if m.DeleteFn != nil {
		return m.DeleteFn(ctx, id)
	}
	return nil
}
func (m *MockUserRepo) ListAdminUsersPaged(ctx context.Context, params models.AdminListPageParams, defaultQuotaBytes int64, activeVoiceUserIDs []string) (models.AdminUserListPage, error) {
	if m.ListAdminUsersPagedFn != nil {
		return m.ListAdminUsersPagedFn(ctx, params, defaultQuotaBytes, activeVoiceUserIDs)
	}
	return models.AdminUserListPage{}, nil
}
func (m *MockUserRepo) UpdateLastVoiceActivity(ctx context.Context, userID string) error {
	if m.UpdateLastVoiceActivityFn != nil {
		return m.UpdateLastVoiceActivityFn(ctx, userID)
	}
	return nil
}
func (m *MockUserRepo) PlatformBan(ctx context.Context, userID, reason, bannedBy string) error {
	if m.PlatformBanFn != nil {
		return m.PlatformBanFn(ctx, userID, reason, bannedBy)
	}
	return nil
}
func (m *MockUserRepo) PlatformUnban(ctx context.Context, userID string) error {
	if m.PlatformUnbanFn != nil {
		return m.PlatformUnbanFn(ctx, userID)
	}
	return nil
}
func (m *MockUserRepo) IsEmailPlatformBanned(ctx context.Context, email string) (bool, error) {
	if m.IsEmailPlatformBannedFn != nil {
		return m.IsEmailPlatformBannedFn(ctx, email)
	}
	return false, nil
}
func (m *MockUserRepo) DeleteAllMessagesByUser(ctx context.Context, userID string) (models.ChangedConversations, error) {
	if m.DeleteAllMessagesByUserFn != nil {
		return m.DeleteAllMessagesByUserFn(ctx, userID)
	}
	return models.ChangedConversations{}, nil
}
func (m *MockUserRepo) HardDeleteUser(ctx context.Context, userID string, byAdmin bool) (models.UserDeletion, error) {
	if m.HardDeleteUserFn != nil {
		return m.HardDeleteUserFn(ctx, userID, byAdmin)
	}
	return models.UserDeletion{}, nil
}
func (m *MockUserRepo) SoftDelete(ctx context.Context, userID string, byAdmin bool) error {
	if m.SoftDeleteFn != nil {
		return m.SoftDeleteFn(ctx, userID, byAdmin)
	}
	return nil
}
func (m *MockUserRepo) Restore(ctx context.Context, userID string) error {
	if m.RestoreFn != nil {
		return m.RestoreFn(ctx, userID)
	}
	return nil
}
func (m *MockUserRepo) ListSoftDeletedExpired(ctx context.Context, ttlDays int) ([]models.User, error) {
	if m.ListSoftDeletedExpiredFn != nil {
		return m.ListSoftDeletedExpiredFn(ctx, ttlDays)
	}
	return nil, nil
}
func (m *MockUserRepo) SetPlatformAdmin(ctx context.Context, userID string, isAdmin bool) error {
	if m.SetPlatformAdminFn != nil {
		return m.SetPlatformAdminFn(ctx, userID, isAdmin)
	}
	return nil
}
func (m *MockUserRepo) MarkFeedbackSeen(_ context.Context, _ string) error { return nil }
func (m *MockUserRepo) MarkReportsSeen(_ context.Context, _ string) error  { return nil }
func (m *MockUserRepo) ListPlatformAdminEmails(_ context.Context) ([]string, error) {
	return nil, nil
}
func (m *MockUserRepo) UpdatePrefStatus(_ context.Context, _ string, _ models.UserStatus) error {
	return nil
}
func (m *MockUserRepo) SetDownloadPromptSeen(_ context.Context, _ string) error {
	return nil
}
func (m *MockUserRepo) SetWelcomeSeen(_ context.Context, _ string) error {
	return nil
}
func (m *MockUserRepo) InsertPlatformBan(ctx context.Context, email, username, userID, reason, bannedBy string) error {
	if m.InsertPlatformBanFn != nil {
		return m.InsertPlatformBanFn(ctx, email, username, userID, reason, bannedBy)
	}
	return nil
}
func (m *MockUserRepo) DeletePlatformBan(ctx context.Context, userID string) error {
	if m.DeletePlatformBanFn != nil {
		return m.DeletePlatformBanFn(ctx, userID)
	}
	return nil
}
func (m *MockUserRepo) IsUsernamePlatformBanned(ctx context.Context, username string) (bool, error) {
	if m.IsUsernamePlatformBannedFn != nil {
		return m.IsUsernamePlatformBannedFn(ctx, username)
	}
	return false, nil
}
func (m *MockUserRepo) GetActiveByID(ctx context.Context, id string) (*models.User, error) {
	if m.GetActiveByIDFn != nil {
		return m.GetActiveByIDFn(ctx, id)
	}
	if m.GetByIDFn != nil {
		return m.GetByIDFn(ctx, id)
	}
	return nil, nil
}
func (m *MockUserRepo) GetActiveByUsername(ctx context.Context, username string) (*models.User, error) {
	if m.GetActiveByUsernameFn != nil {
		return m.GetActiveByUsernameFn(ctx, username)
	}
	if m.GetByUsernameFn != nil {
		return m.GetByUsernameFn(ctx, username)
	}
	return nil, nil
}
func (m *MockUserRepo) IsPlatformBannedByUserID(ctx context.Context, userID string) (bool, error) {
	if m.IsPlatformBannedByUserIDFn != nil {
		return m.IsPlatformBannedByUserIDFn(ctx, userID)
	}
	return false, nil
}

// ─── SessionRepository mock ───

type MockSessionRepo struct {
	CreateFn              func(ctx context.Context, session *models.Session) error
	GetByIDFn             func(ctx context.Context, id string) (*models.Session, error)
	GetByLegacyTokenFn    func(ctx context.Context, rawToken, tokenHash string) (*models.Session, error)
	RotateFn              func(ctx context.Context, current *models.Session, next models.SessionRotation) (bool, error)
	ListByUserFn          func(ctx context.Context, userID string) ([]models.Session, error)
	DeleteForUserFn       func(ctx context.Context, id, userID string) (bool, error)
	DeleteOthersForUserFn func(ctx context.Context, userID, keepID string) ([]string, error)
	DeleteByIDFn          func(ctx context.Context, id string) error
	DeleteByUserIDFn      func(ctx context.Context, userID string) error
	DeleteExpiredFn       func(ctx context.Context, now time.Time) (int64, error)
	ClearPendingFn        func(ctx context.Context, cutoff time.Time) (int64, error)
}

func (m *MockSessionRepo) Create(ctx context.Context, session *models.Session) error {
	if m.CreateFn != nil {
		return m.CreateFn(ctx, session)
	}
	return nil
}
func (m *MockSessionRepo) GetByID(ctx context.Context, id string) (*models.Session, error) {
	return m.GetByIDFn(ctx, id)
}
func (m *MockSessionRepo) GetByLegacyToken(ctx context.Context, rawToken, tokenHash string) (*models.Session, error) {
	return m.GetByLegacyTokenFn(ctx, rawToken, tokenHash)
}
func (m *MockSessionRepo) Rotate(ctx context.Context, current *models.Session, next models.SessionRotation) (bool, error) {
	return m.RotateFn(ctx, current, next)
}
func (m *MockSessionRepo) ListByUser(ctx context.Context, userID string) ([]models.Session, error) {
	return m.ListByUserFn(ctx, userID)
}
func (m *MockSessionRepo) DeleteForUser(ctx context.Context, id, userID string) (bool, error) {
	return m.DeleteForUserFn(ctx, id, userID)
}
func (m *MockSessionRepo) DeleteOthersForUser(ctx context.Context, userID, keepID string) ([]string, error) {
	return m.DeleteOthersForUserFn(ctx, userID, keepID)
}
func (m *MockSessionRepo) DeleteByID(ctx context.Context, id string) error {
	if m.DeleteByIDFn != nil {
		return m.DeleteByIDFn(ctx, id)
	}
	return nil
}
func (m *MockSessionRepo) DeleteByUserID(ctx context.Context, userID string) error {
	if m.DeleteByUserIDFn != nil {
		return m.DeleteByUserIDFn(ctx, userID)
	}
	return nil
}
func (m *MockSessionRepo) DeleteExpired(ctx context.Context, now time.Time) (int64, error) {
	if m.DeleteExpiredFn != nil {
		return m.DeleteExpiredFn(ctx, now)
	}
	return 0, nil
}
func (m *MockSessionRepo) ClearPending(ctx context.Context, cutoff time.Time) (int64, error) {
	if m.ClearPendingFn != nil {
		return m.ClearPendingFn(ctx, cutoff)
	}
	return 0, nil
}

// ─── PasswordResetRepository mock ───

type MockResetRepo struct {
	CreateFn            func(ctx context.Context, token *models.PasswordResetToken) error
	GetByTokenHashFn    func(ctx context.Context, tokenHash string) (*models.PasswordResetToken, error)
	DeleteByIDFn        func(ctx context.Context, id string) error
	DeleteByUserIDFn    func(ctx context.Context, userID string) error
	DeleteExpiredFn     func(ctx context.Context) error
	GetLatestByUserIDFn func(ctx context.Context, userID string) (*models.PasswordResetToken, error)
}

func (m *MockResetRepo) Create(ctx context.Context, token *models.PasswordResetToken) error {
	if m.CreateFn != nil {
		return m.CreateFn(ctx, token)
	}
	return nil
}
func (m *MockResetRepo) GetByTokenHash(ctx context.Context, tokenHash string) (*models.PasswordResetToken, error) {
	if m.GetByTokenHashFn != nil {
		return m.GetByTokenHashFn(ctx, tokenHash)
	}
	return nil, nil
}
func (m *MockResetRepo) DeleteByID(ctx context.Context, id string) error {
	if m.DeleteByIDFn != nil {
		return m.DeleteByIDFn(ctx, id)
	}
	return nil
}
func (m *MockResetRepo) DeleteByUserID(ctx context.Context, userID string) error {
	if m.DeleteByUserIDFn != nil {
		return m.DeleteByUserIDFn(ctx, userID)
	}
	return nil
}
func (m *MockResetRepo) DeleteExpired(ctx context.Context) error {
	if m.DeleteExpiredFn != nil {
		return m.DeleteExpiredFn(ctx)
	}
	return nil
}
func (m *MockResetRepo) GetLatestByUserID(ctx context.Context, userID string) (*models.PasswordResetToken, error) {
	if m.GetLatestByUserIDFn != nil {
		return m.GetLatestByUserIDFn(ctx, userID)
	}
	return nil, nil
}

// ─── RoleRepository mock ───

type MockRoleRepo struct {
	GetByIDFn              func(ctx context.Context, id string) (*models.Role, error)
	GetAllByServerFn       func(ctx context.Context, serverID string) ([]models.Role, error)
	GetDefaultByServerFn   func(ctx context.Context, serverID string) (*models.Role, error)
	GetByUserIDAndServerFn func(ctx context.Context, userID, serverID string) ([]models.Role, error)
	GetByServerGroupedByUserFn func(ctx context.Context, serverID string) (map[string][]models.Role, error)
	GetNamesFn                 func(ctx context.Context, ids []string) (map[string]string, error)
	GetByUsersAndServerFn      func(ctx context.Context, serverID string, userIDs []string) (map[string][]models.Role, error)
	GetMaxPositionFn       func(ctx context.Context, serverID string) (int, error)
	CreateFn               func(ctx context.Context, role *models.Role) error
	UpdateFn               func(ctx context.Context, roleID string, change *models.UpdateRoleRequest) (*models.Role, error)
	DeleteFn               func(ctx context.Context, id string) error
	UpdatePositionsFn      func(ctx context.Context, items []models.PositionUpdate) error
	AssignToUserFn         func(ctx context.Context, userID, roleID, serverID string) error
	RemoveFromUserFn       func(ctx context.Context, userID, roleID string) error
}

func (m *MockRoleRepo) GetByID(ctx context.Context, id string) (*models.Role, error) {
	if m.GetByIDFn != nil {
		return m.GetByIDFn(ctx, id)
	}
	return nil, nil
}
func (m *MockRoleRepo) GetAllByServer(ctx context.Context, serverID string) ([]models.Role, error) {
	if m.GetAllByServerFn != nil {
		return m.GetAllByServerFn(ctx, serverID)
	}
	return nil, nil
}
func (m *MockRoleRepo) GetDefaultByServer(ctx context.Context, serverID string) (*models.Role, error) {
	if m.GetDefaultByServerFn != nil {
		return m.GetDefaultByServerFn(ctx, serverID)
	}
	return nil, nil
}
func (m *MockRoleRepo) GetByUserIDAndServer(ctx context.Context, userID, serverID string) ([]models.Role, error) {
	if m.GetByUserIDAndServerFn != nil {
		return m.GetByUserIDAndServerFn(ctx, userID, serverID)
	}
	return nil, nil
}
func (m *MockRoleRepo) GetByServerGroupedByUser(ctx context.Context, serverID string) (map[string][]models.Role, error) {
	if m.GetByServerGroupedByUserFn != nil {
		return m.GetByServerGroupedByUserFn(ctx, serverID)
	}
	return nil, nil
}
func (m *MockRoleRepo) GetNames(ctx context.Context, ids []string) (map[string]string, error) {
	if m.GetNamesFn != nil {
		return m.GetNamesFn(ctx, ids)
	}
	return nil, nil
}
func (m *MockRoleRepo) GetByUsersAndServer(ctx context.Context, serverID string, userIDs []string) (map[string][]models.Role, error) {
	if m.GetByUsersAndServerFn != nil {
		return m.GetByUsersAndServerFn(ctx, serverID, userIDs)
	}
	return nil, nil
}
func (m *MockRoleRepo) GetMaxPosition(ctx context.Context, serverID string) (int, error) {
	if m.GetMaxPositionFn != nil {
		return m.GetMaxPositionFn(ctx, serverID)
	}
	return 0, nil
}
func (m *MockRoleRepo) Create(ctx context.Context, role *models.Role) error {
	if m.CreateFn != nil {
		return m.CreateFn(ctx, role)
	}
	return nil
}
func (m *MockRoleRepo) Update(ctx context.Context, roleID string, change *models.UpdateRoleRequest) (*models.Role, error) {
	if m.UpdateFn != nil {
		return m.UpdateFn(ctx, roleID, change)
	}
	return &models.Role{ID: roleID}, nil
}
func (m *MockRoleRepo) Delete(ctx context.Context, id string) error {
	if m.DeleteFn != nil {
		return m.DeleteFn(ctx, id)
	}
	return nil
}
func (m *MockRoleRepo) UpdatePositions(ctx context.Context, items []models.PositionUpdate) error {
	if m.UpdatePositionsFn != nil {
		return m.UpdatePositionsFn(ctx, items)
	}
	return nil
}
func (m *MockRoleRepo) AssignToUser(ctx context.Context, userID, roleID, serverID string) error {
	if m.AssignToUserFn != nil {
		return m.AssignToUserFn(ctx, userID, roleID, serverID)
	}
	return nil
}
func (m *MockRoleRepo) RemoveFromUser(ctx context.Context, userID, roleID string) error {
	if m.RemoveFromUserFn != nil {
		return m.RemoveFromUserFn(ctx, userID, roleID)
	}
	return nil
}

// ─── ChannelPermissionRepository mock ───

type MockChannelPermRepo struct {
	GetByChannelFn         func(ctx context.Context, channelID string) ([]models.ChannelPermissionOverride, error)
	GetByChannelAndRolesFn func(ctx context.Context, channelID string, roleIDs []string) ([]models.ChannelPermissionOverride, error)
	GetByRolesFn           func(ctx context.Context, roleIDs []string) ([]models.ChannelPermissionOverride, error)
	SetFn                  func(ctx context.Context, override *models.ChannelPermissionOverride) error
	DeleteFn               func(ctx context.Context, channelID, roleID string) error
	DeleteAllByChannelFn   func(ctx context.Context, channelID string) error
}

func (m *MockChannelPermRepo) GetByChannel(ctx context.Context, channelID string) ([]models.ChannelPermissionOverride, error) {
	if m.GetByChannelFn != nil {
		return m.GetByChannelFn(ctx, channelID)
	}
	return nil, nil
}
func (m *MockChannelPermRepo) GetByChannelAndRoles(ctx context.Context, channelID string, roleIDs []string) ([]models.ChannelPermissionOverride, error) {
	if m.GetByChannelAndRolesFn != nil {
		return m.GetByChannelAndRolesFn(ctx, channelID, roleIDs)
	}
	return nil, nil
}
func (m *MockChannelPermRepo) GetByRoles(ctx context.Context, roleIDs []string) ([]models.ChannelPermissionOverride, error) {
	if m.GetByRolesFn != nil {
		return m.GetByRolesFn(ctx, roleIDs)
	}
	return nil, nil
}
func (m *MockChannelPermRepo) Set(ctx context.Context, override *models.ChannelPermissionOverride) error {
	if m.SetFn != nil {
		return m.SetFn(ctx, override)
	}
	return nil
}
func (m *MockChannelPermRepo) Delete(ctx context.Context, channelID, roleID string) error {
	if m.DeleteFn != nil {
		return m.DeleteFn(ctx, channelID, roleID)
	}
	return nil
}
func (m *MockChannelPermRepo) DeleteAllByChannel(ctx context.Context, channelID string) error {
	if m.DeleteAllByChannelFn != nil {
		return m.DeleteAllByChannelFn(ctx, channelID)
	}
	return nil
}

// ─── ChannelRepository mock (ChannelGetter) ───

type MockChannelRepo struct {
	GetByIDFn         func(ctx context.Context, id string) (*models.Channel, error)
	GetAllByServerFn  func(ctx context.Context, serverID string) ([]models.Channel, error)
	GetByCategoryIDFn func(ctx context.Context, categoryID string) ([]models.Channel, error)
	CreateFn          func(ctx context.Context, channel *models.Channel) error
	UpdateFn          func(ctx context.Context, channelID string, change *models.UpdateChannelRequest) (*models.Channel, error)
	DeleteFn          func(ctx context.Context, id string) error
	GetMaxPositionFn  func(ctx context.Context, categoryID string) (int, error)
	UpdatePositionsFn func(ctx context.Context, items []models.PositionUpdate) error
}

func (m *MockChannelRepo) GetByID(ctx context.Context, id string) (*models.Channel, error) {
	if m.GetByIDFn != nil {
		return m.GetByIDFn(ctx, id)
	}
	return nil, nil
}
func (m *MockChannelRepo) GetAllByServer(ctx context.Context, serverID string) ([]models.Channel, error) {
	if m.GetAllByServerFn != nil {
		return m.GetAllByServerFn(ctx, serverID)
	}
	return nil, nil
}
func (m *MockChannelRepo) GetByCategoryID(ctx context.Context, categoryID string) ([]models.Channel, error) {
	if m.GetByCategoryIDFn != nil {
		return m.GetByCategoryIDFn(ctx, categoryID)
	}
	return nil, nil
}
func (m *MockChannelRepo) Create(ctx context.Context, channel *models.Channel) error {
	if m.CreateFn != nil {
		return m.CreateFn(ctx, channel)
	}
	return nil
}
func (m *MockChannelRepo) Update(ctx context.Context, channelID string, change *models.UpdateChannelRequest) (*models.Channel, error) {
	if m.UpdateFn != nil {
		return m.UpdateFn(ctx, channelID, change)
	}
	return &models.Channel{ID: channelID}, nil
}
func (m *MockChannelRepo) Delete(ctx context.Context, id string) error {
	if m.DeleteFn != nil {
		return m.DeleteFn(ctx, id)
	}
	return nil
}
func (m *MockChannelRepo) GetMaxPosition(ctx context.Context, categoryID string) (int, error) {
	if m.GetMaxPositionFn != nil {
		return m.GetMaxPositionFn(ctx, categoryID)
	}
	return 0, nil
}
func (m *MockChannelRepo) UpdatePositions(ctx context.Context, items []models.PositionUpdate) error {
	if m.UpdatePositionsFn != nil {
		return m.UpdatePositionsFn(ctx, items)
	}
	return nil
}

// ─── MessageRepository mock ───

type MockMessageRepo struct {
	CreateFn           func(ctx context.Context, message *models.Message) error
	GetByAuthorNonceFn func(ctx context.Context, userID, nonce string) (string, string, error)
	CreatePositionFn   func(ctx context.Context, channelID, messageID string) (models.ChangePosition, error)
	GetByIDFn          func(ctx context.Context, id string) (*models.Message, error)
	GetByChannelIDFn   func(ctx context.Context, channelID string, beforeID string, limit int) ([]models.Message, error)
	UpdateFn           func(ctx context.Context, message *models.Message) error
	DeleteFn           func(ctx context.Context, message *models.Message) error
	InChannelFn        func(ctx context.Context, messageID, channelID string) (bool, error)
	ChangeLogHeadFn    func(ctx context.Context) (int64, error)
	ChangesFn          func(ctx context.Context, channelID string, after int64, limit int, creates bool) (*models.MessageChanges, error)
}

func (m *MockMessageRepo) Create(ctx context.Context, message *models.Message) error {
	if m.CreateFn != nil {
		return m.CreateFn(ctx, message)
	}
	return nil
}
func (m *MockMessageRepo) GetByAuthorNonce(ctx context.Context, userID, nonce string) (string, string, error) {
	if m.GetByAuthorNonceFn != nil {
		return m.GetByAuthorNonceFn(ctx, userID, nonce)
	}
	return "", "", pkg.ErrNotFound
}
func (m *MockMessageRepo) CreatePosition(ctx context.Context, channelID, messageID string) (models.ChangePosition, error) {
	if m.CreatePositionFn != nil {
		return m.CreatePositionFn(ctx, channelID, messageID)
	}
	return models.ChangePosition{}, nil
}
func (m *MockMessageRepo) GetByID(ctx context.Context, id string) (*models.Message, error) {
	if m.GetByIDFn != nil {
		return m.GetByIDFn(ctx, id)
	}
	return nil, nil
}
func (m *MockMessageRepo) GetByChannelID(ctx context.Context, channelID string, beforeID string, limit int) ([]models.Message, error) {
	if m.GetByChannelIDFn != nil {
		return m.GetByChannelIDFn(ctx, channelID, beforeID, limit)
	}
	return nil, nil
}
func (m *MockMessageRepo) Update(ctx context.Context, message *models.Message) error {
	if m.UpdateFn != nil {
		return m.UpdateFn(ctx, message)
	}
	return nil
}
func (m *MockMessageRepo) Delete(ctx context.Context, message *models.Message) error {
	if m.DeleteFn != nil {
		return m.DeleteFn(ctx, message)
	}
	return nil
}
func (m *MockMessageRepo) InChannel(ctx context.Context, messageID, channelID string) (bool, error) {
	if m.InChannelFn != nil {
		return m.InChannelFn(ctx, messageID, channelID)
	}
	return true, nil
}
func (m *MockMessageRepo) ChangeLogHead(ctx context.Context) (int64, error) {
	if m.ChangeLogHeadFn != nil {
		return m.ChangeLogHeadFn(ctx)
	}
	return 0, nil
}
func (m *MockMessageRepo) Changes(ctx context.Context, channelID string, after int64, limit int, creates bool) (*models.MessageChanges, error) {
	if m.ChangesFn != nil {
		return m.ChangesFn(ctx, channelID, after, limit, creates)
	}
	return &models.MessageChanges{Edited: []models.Message{}, Deleted: []string{}, Complete: true}, nil
}

// ─── WS mock (Broadcaster, EventPublisher) ───

type MockBroadcaster struct {
	BroadcastToAllFn          func(event ws.Event)
	BroadcastToAllExceptFn    func(excludeUserID string, event ws.Event)
	BroadcastToUserFn         func(userID string, event ws.Event)
	// BroadcastToUserAppFn; when nil, an app-scoped send goes to BroadcastToUserFn, as the hub does for no app.
	BroadcastToUserAppFn func(userID, app string, event ws.Event)
	BroadcastToUsersFn        func(userIDs []string, event ws.Event)
	BroadcastToServerFn       func(serverID string, event ws.Event)
	BroadcastToServerExceptFn func(serverID, excludeUserID string, event ws.Event)
}

func (m *MockBroadcaster) BroadcastToAll(event ws.Event) {
	if m.BroadcastToAllFn != nil {
		m.BroadcastToAllFn(event)
	}
}
func (m *MockBroadcaster) BroadcastToAllExcept(excludeUserID string, event ws.Event) {
	if m.BroadcastToAllExceptFn != nil {
		m.BroadcastToAllExceptFn(excludeUserID, event)
	}
}
func (m *MockBroadcaster) BroadcastToUser(userID string, event ws.Event) {
	if m.BroadcastToUserFn != nil {
		m.BroadcastToUserFn(userID, event)
	}
}
func (m *MockBroadcaster) BroadcastToUserApp(userID, app string, event ws.Event) {
	if m.BroadcastToUserAppFn != nil {
		m.BroadcastToUserAppFn(userID, app, event)
		return
	}
	m.BroadcastToUser(userID, event)
}
func (m *MockBroadcaster) BroadcastToUsers(userIDs []string, event ws.Event) {
	if m.BroadcastToUsersFn != nil {
		m.BroadcastToUsersFn(userIDs, event)
	}
}
func (m *MockBroadcaster) BroadcastToServer(serverID string, event ws.Event) {
	if m.BroadcastToServerFn != nil {
		m.BroadcastToServerFn(serverID, event)
	}
}
func (m *MockBroadcaster) BroadcastToServerExcept(serverID, excludeUserID string, event ws.Event) {
	if m.BroadcastToServerExceptFn != nil {
		m.BroadcastToServerExceptFn(serverID, excludeUserID, event)
	}
}

// MockEventPublisher satisfies ws.EventPublisher (Broadcaster + UserStateProvider + ClientManager).
type MockEventPublisher struct {
	MockBroadcaster
	GetOnlineUserIDsFn          func() []string
	IsOnlineFn                  func(userID string) bool
	GetOnlineUserIDsForServerFn func(serverID string) []string
	GetPresenceAudienceFn       func(userID string) []string
	AddPresencePeerFn           func(userA, userB string)
	RemovePresencePeerFn        func(userA, userB string)
	SetInvisibleFn              func(userID string, invisible bool)
	DisconnectUserFn            func(userID string)
	RevokeAuthSessionsFn        func(userID string, authSessionIDs []string)
	RevokeAuthSessionsExceptFn  func(userID string, keep ...string)
	RetagAuthSessionFn          func(userID, from, to string)
	SetUserInfoFn               func(userID, username, displayName, avatarURL string)
	AddClientServerIDFn         func(userID, serverID string)
	RemoveClientServerIDFn      func(userID, serverID string)
}

func (m *MockEventPublisher) IsOnline(userID string) bool {
	if m.IsOnlineFn != nil {
		return m.IsOnlineFn(userID)
	}
	return false
}

func (m *MockEventPublisher) GetOnlineUserIDs() []string {
	if m.GetOnlineUserIDsFn != nil {
		return m.GetOnlineUserIDsFn()
	}
	return nil
}
func (m *MockEventPublisher) GetOnlineUserIDsForServer(serverID string) []string {
	if m.GetOnlineUserIDsForServerFn != nil {
		return m.GetOnlineUserIDsForServerFn(serverID)
	}
	return nil
}
func (m *MockEventPublisher) RemovePresencePeer(userA, userB string) {
	if m.RemovePresencePeerFn != nil {
		m.RemovePresencePeerFn(userA, userB)
	}
}
func (m *MockEventPublisher) AddPresencePeer(userA, userB string) {
	if m.AddPresencePeerFn != nil {
		m.AddPresencePeerFn(userA, userB)
	}
}
func (m *MockEventPublisher) GetPresenceAudience(userID string) []string {
	if m.GetPresenceAudienceFn != nil {
		return m.GetPresenceAudienceFn(userID)
	}
	return nil
}
func (m *MockEventPublisher) GetOnlineCountsForServers(serverIDs []string) map[string]int {
	return map[string]int{}
}
func (m *MockEventPublisher) SetInvisible(userID string, invisible bool) {
	if m.SetInvisibleFn != nil {
		m.SetInvisibleFn(userID, invisible)
	}
}
func (m *MockEventPublisher) DisconnectUser(userID string) {
	if m.DisconnectUserFn != nil {
		m.DisconnectUserFn(userID)
	}
}
func (m *MockEventPublisher) RevokeAuthSessions(userID string, authSessionIDs []string) {
	if m.RevokeAuthSessionsFn != nil {
		m.RevokeAuthSessionsFn(userID, authSessionIDs)
	}
}
func (m *MockEventPublisher) RevokeAuthSessionsExcept(userID string, keep ...string) {
	if m.RevokeAuthSessionsExceptFn != nil {
		m.RevokeAuthSessionsExceptFn(userID, keep...)
	}
}
func (m *MockEventPublisher) RetagAuthSession(userID, from, to string) {
	if m.RetagAuthSessionFn != nil {
		m.RetagAuthSessionFn(userID, from, to)
	}
}
func (m *MockEventPublisher) SetUserInfo(userID, username, displayName, avatarURL string) {
	if m.SetUserInfoFn != nil {
		m.SetUserInfoFn(userID, username, displayName, avatarURL)
	}
}
func (m *MockEventPublisher) AddClientServerID(userID, serverID string) {
	if m.AddClientServerIDFn != nil {
		m.AddClientServerIDFn(userID, serverID)
	}
}
func (m *MockEventPublisher) RemoveClientServerID(userID, serverID string) {
	if m.RemoveClientServerIDFn != nil {
		m.RemoveClientServerIDFn(userID, serverID)
	}
}

// ─── EmailSender mock ───

type MockEmailSender struct {
	SendPasswordResetFn             func(ctx context.Context, toEmail, token string) error
	SendPlatformBanNotificationFn   func(ctx context.Context, toEmail, reason string) error
	SendAccountDeleteNotificationFn func(ctx context.Context, toEmail, reason string) error
	SendServerDeleteNotificationFn  func(ctx context.Context, toEmail, serverName, reason string) error
}

func (m *MockEmailSender) SendPasswordReset(ctx context.Context, toEmail, token string) error {
	if m.SendPasswordResetFn != nil {
		return m.SendPasswordResetFn(ctx, toEmail, token)
	}
	return nil
}
func (m *MockEmailSender) SendPlatformBanNotification(ctx context.Context, toEmail, reason string) error {
	if m.SendPlatformBanNotificationFn != nil {
		return m.SendPlatformBanNotificationFn(ctx, toEmail, reason)
	}
	return nil
}
func (m *MockEmailSender) SendAccountDeleteNotification(ctx context.Context, toEmail, reason string) error {
	if m.SendAccountDeleteNotificationFn != nil {
		return m.SendAccountDeleteNotificationFn(ctx, toEmail, reason)
	}
	return nil
}
func (m *MockEmailSender) SendServerDeleteNotification(ctx context.Context, toEmail, serverName, reason string) error {
	if m.SendServerDeleteNotificationFn != nil {
		return m.SendServerDeleteNotificationFn(ctx, toEmail, serverName, reason)
	}
	return nil
}
func (m *MockEmailSender) SendNewFeedbackNotification(_ context.Context, _, _, _, _ string) error {
	return nil
}
func (m *MockEmailSender) SendNewReportNotification(_ context.Context, _, _, _, _ string) error {
	return nil
}
func (m *MockEmailSender) SendNewServerReportNotification(_ context.Context, _, _, _, _ string) error {
	return nil
}

// ─── MockBroadcastAndOnline satisfies ws.BroadcastAndOnline ───

type MockBroadcastAndOnline struct {
	MockBroadcaster
	GetOnlineUserIDsFn          func() []string
	IsOnlineFn                  func(userID string) bool
	GetOnlineUserIDsForServerFn func(serverID string) []string
}

func (m *MockBroadcastAndOnline) IsOnline(string) bool { return false }

func (m *MockBroadcastAndOnline) GetOnlineUserIDs() []string {
	if m.GetOnlineUserIDsFn != nil {
		return m.GetOnlineUserIDsFn()
	}
	return nil
}
func (m *MockBroadcastAndOnline) GetOnlineUserIDsForServer(serverID string) []string {
	if m.GetOnlineUserIDsForServerFn != nil {
		return m.GetOnlineUserIDsForServerFn(serverID)
	}
	return nil
}
func (m *MockBroadcastAndOnline) GetOnlineCountsForServers(serverIDs []string) map[string]int {
	return map[string]int{}
}

// ─── AttachmentRepository mock ───

type MockAttachmentRepo struct {
	CreateFn          func(ctx context.Context, attachment *models.Attachment) error
	GetByMessageIDFn  func(ctx context.Context, messageID string) ([]models.Attachment, error)
	GetByMessageIDsFn func(ctx context.Context, messageIDs []string) ([]models.Attachment, error)
}

func (m *MockAttachmentRepo) Create(ctx context.Context, attachment *models.Attachment) error {
	if m.CreateFn != nil {
		return m.CreateFn(ctx, attachment)
	}
	return nil
}
func (m *MockAttachmentRepo) GetByMessageID(ctx context.Context, messageID string) ([]models.Attachment, error) {
	if m.GetByMessageIDFn != nil {
		return m.GetByMessageIDFn(ctx, messageID)
	}
	return nil, nil
}
func (m *MockAttachmentRepo) GetByMessageIDs(ctx context.Context, messageIDs []string) ([]models.Attachment, error) {
	if m.GetByMessageIDsFn != nil {
		return m.GetByMessageIDsFn(ctx, messageIDs)
	}
	return nil, nil
}

// ─── MentionRepository mock ───

type MockMentionRepo struct {
	SaveMentionsFn        func(ctx context.Context, messageID string, userIDs []string) error
	DeleteByMessageIDFn   func(ctx context.Context, messageID string) error
	GetMentionedUserIDsFn func(ctx context.Context, messageID string) ([]string, error)
	GetByMessageIDsFn     func(ctx context.Context, messageIDs []string) (map[string][]string, error)
}

func (m *MockMentionRepo) SaveMentions(ctx context.Context, messageID string, userIDs []string) error {
	if m.SaveMentionsFn != nil {
		return m.SaveMentionsFn(ctx, messageID, userIDs)
	}
	return nil
}
func (m *MockMentionRepo) DeleteByMessageID(ctx context.Context, messageID string) error {
	if m.DeleteByMessageIDFn != nil {
		return m.DeleteByMessageIDFn(ctx, messageID)
	}
	return nil
}
func (m *MockMentionRepo) GetMentionedUserIDs(ctx context.Context, messageID string) ([]string, error) {
	if m.GetMentionedUserIDsFn != nil {
		return m.GetMentionedUserIDsFn(ctx, messageID)
	}
	return nil, nil
}
func (m *MockMentionRepo) GetByMessageIDs(ctx context.Context, messageIDs []string) (map[string][]string, error) {
	if m.GetByMessageIDsFn != nil {
		return m.GetByMessageIDsFn(ctx, messageIDs)
	}
	return nil, nil
}

// ─── RoleMentionRepository mock ───

type MockRoleMentionRepo struct {
	SaveRoleMentionsFn  func(ctx context.Context, messageID string, roleIDs []string) error
	DeleteByMessageIDFn func(ctx context.Context, messageID string) error
	GetByMessageIDsFn   func(ctx context.Context, messageIDs []string) (map[string][]string, error)
}

func (m *MockRoleMentionRepo) SaveRoleMentions(ctx context.Context, messageID string, roleIDs []string) error {
	if m.SaveRoleMentionsFn != nil {
		return m.SaveRoleMentionsFn(ctx, messageID, roleIDs)
	}
	return nil
}
func (m *MockRoleMentionRepo) DeleteByMessageID(ctx context.Context, messageID string) error {
	if m.DeleteByMessageIDFn != nil {
		return m.DeleteByMessageIDFn(ctx, messageID)
	}
	return nil
}
func (m *MockRoleMentionRepo) GetByMessageIDs(ctx context.Context, messageIDs []string) (map[string][]string, error) {
	if m.GetByMessageIDsFn != nil {
		return m.GetByMessageIDsFn(ctx, messageIDs)
	}
	return nil, nil
}

// ─── ReactionRepository mock ───

type MockReactionRepo struct {
	ToggleFn          func(ctx context.Context, messageID, userID, emoji string) (*models.ReactionChange, error)
	GetByMessageIDsFn func(ctx context.Context, messageIDs []string) (map[string][]models.ReactionGroup, error)
}

func (m *MockReactionRepo) Toggle(ctx context.Context, messageID, userID, emoji string) (*models.ReactionChange, error) {
	if m.ToggleFn != nil {
		return m.ToggleFn(ctx, messageID, userID, emoji)
	}
	return &models.ReactionChange{}, nil
}
func (m *MockReactionRepo) GetByMessageIDs(ctx context.Context, messageIDs []string) (map[string][]models.ReactionGroup, error) {
	if m.GetByMessageIDsFn != nil {
		return m.GetByMessageIDsFn(ctx, messageIDs)
	}
	return nil, nil
}

// ─── ChannelPermResolver mock ───

type MockChannelPermResolver struct {
	ResolveChannelPermissionsFn func(ctx context.Context, userID, channelID string) (models.Permission, error)
	// The batched forms default to ResolveChannelPermissionsFn per item, so a test that sets only it
	// gets the same answers from every form.
	FilterUsersWithPermissionFn      func(ctx context.Context, channelID string, userIDs []string, required models.Permission) ([]string, error)
	ResolveUserChannelsPermissionsFn func(ctx context.Context, userID, serverID string, channelIDs []string) (map[string]models.Permission, error)
}

func (m *MockChannelPermResolver) FilterUsersWithPermission(ctx context.Context, channelID string, userIDs []string, required models.Permission) ([]string, error) {
	if m.FilterUsersWithPermissionFn != nil {
		return m.FilterUsersWithPermissionFn(ctx, channelID, userIDs, required)
	}
	var out []string
	for _, uid := range userIDs {
		perms, err := m.ResolveChannelPermissions(ctx, uid, channelID)
		if err != nil {
			return nil, err
		}
		if perms&required == required || perms.Has(models.PermAdmin) {
			out = append(out, uid)
		}
	}
	return out, nil
}

func (m *MockChannelPermResolver) ResolveUserChannelsPermissions(ctx context.Context, userID, serverID string, channelIDs []string) (map[string]models.Permission, error) {
	if m.ResolveUserChannelsPermissionsFn != nil {
		return m.ResolveUserChannelsPermissionsFn(ctx, userID, serverID, channelIDs)
	}
	out := make(map[string]models.Permission, len(channelIDs))
	for _, id := range channelIDs {
		perms, err := m.ResolveChannelPermissions(ctx, userID, id)
		if err != nil {
			return nil, err
		}
		out[id] = perms
	}
	return out, nil
}

func (m *MockChannelPermResolver) ResolveChannelPermissions(ctx context.Context, userID, channelID string) (models.Permission, error) {
	if m.ResolveChannelPermissionsFn != nil {
		return m.ResolveChannelPermissionsFn(ctx, userID, channelID)
	}
	return 0, nil
}

func (m *MockChannelPermResolver) ResolveChannelPermissionsFresh(ctx context.Context, userID, channelID string) (models.Permission, error) {
	return m.ResolveChannelPermissions(ctx, userID, channelID)
}

// ─── ReadStateRepository mock ───

type MockReadStateRepo struct {
	UpsertFn                      func(ctx context.Context, userID, channelID, messageID string) error
	GetUnreadCountsFn             func(ctx context.Context, userID, serverID string) ([]models.UnreadInfo, error)
	MarkAllReadFn                 func(ctx context.Context, userID, serverID string) error
	IncrementUnreadCountsFn       func(ctx context.Context, channelID, excludeUserID string) error
	PrepareMessageDeleteFn        func(ctx context.Context, messageID string) error
	PrepareAuthorMessagesDeleteFn func(ctx context.Context, authorID string) error
	SetMentionSeenFn              func(ctx context.Context, userID, channelID, mentionMessageID string) error
}

func (m *MockReadStateRepo) Upsert(ctx context.Context, userID, channelID, messageID string) error {
	if m.UpsertFn != nil {
		return m.UpsertFn(ctx, userID, channelID, messageID)
	}
	return nil
}
func (m *MockReadStateRepo) GetUnreadCounts(ctx context.Context, userID, serverID string) ([]models.UnreadInfo, error) {
	if m.GetUnreadCountsFn != nil {
		return m.GetUnreadCountsFn(ctx, userID, serverID)
	}
	return nil, nil
}
func (m *MockReadStateRepo) MarkAllRead(ctx context.Context, userID, serverID string) error {
	if m.MarkAllReadFn != nil {
		return m.MarkAllReadFn(ctx, userID, serverID)
	}
	return nil
}
func (m *MockReadStateRepo) IncrementUnreadCounts(ctx context.Context, channelID, excludeUserID string) error {
	if m.IncrementUnreadCountsFn != nil {
		return m.IncrementUnreadCountsFn(ctx, channelID, excludeUserID)
	}
	return nil
}
func (m *MockReadStateRepo) PrepareMessageDelete(ctx context.Context, messageID string) error {
	if m.PrepareMessageDeleteFn != nil {
		return m.PrepareMessageDeleteFn(ctx, messageID)
	}
	return nil
}
func (m *MockReadStateRepo) PrepareAuthorMessagesDelete(ctx context.Context, authorID string) error {
	if m.PrepareAuthorMessagesDeleteFn != nil {
		return m.PrepareAuthorMessagesDeleteFn(ctx, authorID)
	}
	return nil
}
func (m *MockReadStateRepo) SetMentionSeen(ctx context.Context, userID, channelID, mentionMessageID string) error {
	if m.SetMentionSeenFn != nil {
		return m.SetMentionSeenFn(ctx, userID, channelID, mentionMessageID)
	}
	return nil
}

// ─── FileURLSigner mock (no-op, returns URLs unchanged) ───

type MockFileURLSigner struct{}

func (m *MockFileURLSigner) SignURL(fileURL string) string { return fileURL }
func (m *MockFileURLSigner) SignURLPtr(p *string) *string  { return p }

// ─── FileDeleter mock (no-op) ───

type MockFileDeleter struct {
	DeleteFromURLFn        func(storedURL string)
	DeleteFromURLCheckedFn func(storedURL string) error
}

func (m *MockFileDeleter) DeleteFromURL(storedURL string) {
	if m.DeleteFromURLFn != nil {
		m.DeleteFromURLFn(storedURL)
	}
}

func (m *MockFileDeleter) DeleteFromURLChecked(storedURL string) error {
	if m.DeleteFromURLCheckedFn != nil {
		return m.DeleteFromURLCheckedFn(storedURL)
	}
	if m.DeleteFromURLFn != nil {
		m.DeleteFromURLFn(storedURL)
	}
	return nil
}

// ─── StorageService mock (no-op, always succeeds) ───

type MockStorageService struct {
	ReserveFn  func(ctx context.Context, userID string, bytes int64) error
	ReleaseFn  func(ctx context.Context, userID string, bytes int64) error
	GetUsageFn func(ctx context.Context, userID string) (*repository.UserStorage, error)
	SetQuotaFn func(ctx context.Context, userID string, quotaBytes int64) error
}

func (m *MockStorageService) Reserve(ctx context.Context, userID string, bytes int64) error {
	if m.ReserveFn != nil {
		return m.ReserveFn(ctx, userID, bytes)
	}
	return nil
}
func (m *MockStorageService) Release(ctx context.Context, userID string, bytes int64) error {
	if m.ReleaseFn != nil {
		return m.ReleaseFn(ctx, userID, bytes)
	}
	return nil
}
func (m *MockStorageService) GetUsage(ctx context.Context, userID string) (*repository.UserStorage, error) {
	if m.GetUsageFn != nil {
		return m.GetUsageFn(ctx, userID)
	}
	return &repository.UserStorage{UserID: userID, QuotaBytes: 10737418240}, nil
}
func (m *MockStorageService) SetQuota(ctx context.Context, userID string, quotaBytes int64) error {
	if m.SetQuotaFn != nil {
		return m.SetQuotaFn(ctx, userID, quotaBytes)
	}
	return nil
}

// MockFileCleanupService: defined inline in test files that need it
// (not here — *services.CleanupPlan return type would create an import cycle).

// Ptr is the shorthand for the optional pointer fields the models use.
//
// testutil/dbtest declares its own copy rather than calling this one: dbtest is imported by
// repository's tests, and this package imports repository, so depending on it here would close an
// import cycle.
func Ptr[T any](v T) *T { return &v }
