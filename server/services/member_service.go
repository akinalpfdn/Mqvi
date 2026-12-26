package services

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/url"
	"strings"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
)

// MemberService handles member management. All operations are server-scoped.
type MemberService interface {
	GetAll(ctx context.Context, serverID string) ([]models.MemberWithRoles, error)
	GetByID(ctx context.Context, serverID, userID string) (*models.MemberWithRoles, error)
	UpdateProfile(ctx context.Context, userID string, req *models.UpdateProfileRequest) (*models.MemberWithRoles, error)
	ModifyRoles(ctx context.Context, serverID, actorID, targetID string, roleIDs []string) (*models.MemberWithRoles, error)
	Memberships
	Kick(ctx context.Context, serverID, actorID, targetID string) error
	Ban(ctx context.Context, serverID, actorID, targetID, reason string) error
	Unban(ctx context.Context, serverID, userID string) error
	GetBans(ctx context.Context, serverID string) ([]models.Ban, error)
	IsBanned(ctx context.Context, serverID, userID string) (bool, error)
	// SetVoiceEnforcer wires the voice enforcer post-construction.
	SetVoiceEnforcer(enforcer VoiceUserPermissionEnforcer)
	// SetPermCacheInvalidator wires the permission-cache invalidator post-construction.
	SetPermCacheInvalidator(inv PermissionCacheInvalidator)
}

// Memberships is the one way into and out of a server (ISP). The row, the roles, the socket's subscription and what
// everyone is told change together, in one line with everything else that changes or announces a member.
type Memberships interface {
	// Join refuses someone who is banned, and answers errAlreadyMember for a member.
	Join(ctx context.Context, server *models.Server, userID string) error
	Leave(ctx context.Context, serverID, userID string) error
}

var errAlreadyMember = fmt.Errorf("%w: already a member of this server", pkg.ErrBadRequest)

// VoiceDisconnecter disconnects a user from voice everywhere — platform-level removal (ISP).
// actorID banned or deleted the account; empty when its time ran out.
type VoiceDisconnecter interface {
	DisconnectUser(userID, actorID string)
}

// VoiceServerLeaver removes a user from one server's voice on kick/ban (ISP). A member removed
// here may be in a call on another server, which is not this server's to end.
type VoiceServerLeaver interface {
	DisconnectUserFromServer(userID, serverID string, why leaveWhy) bool
}

// VoiceProfileSyncer refreshes a user's cached voice-state profile after a
// profile change, so a voice reconnect doesn't serve a stale (deleted) avatar (ISP).
type VoiceProfileSyncer interface {
	UpdateUserProfile(userID, username, displayName, avatarURL string)
}

// VoiceUserPermissionEnforcer re-applies a single user's voice permissions at the SFU after
// their role assignments change (S3), and resends them the voice state they may now see.
type VoiceUserPermissionEnforcer interface {
	EnforceUserVoicePermissions(userID string)
	ResyncUserVisibility(serverID, userID string)
}

type memberService struct {
	userRepo      repository.UserRepository
	roleRepo      repository.RoleRepository
	banRepo       repository.BanRepository
	serverRepo    repository.ServerRepository
	hub           ws.BroadcastAndManage
	voiceKick     VoiceServerLeaver
	voiceProfile  VoiceProfileSyncer
	voiceEnforcer   VoiceUserPermissionEnforcer // set post-construction, may be nil
	permInvalidator PermissionCacheInvalidator  // set post-construction, may be nil
	urlSigner       FileURLSigner
	voiceSync       VoiceStateSyncer
	members         saveOrder // profiles, roles and memberships: all of them are announced as the same member
}

func (s *memberService) SetVoiceEnforcer(enforcer VoiceUserPermissionEnforcer) {
	s.voiceEnforcer = enforcer
}

func (s *memberService) SetPermCacheInvalidator(inv PermissionCacheInvalidator) {
	s.permInvalidator = inv
}

func NewMemberService(
	userRepo repository.UserRepository,
	roleRepo repository.RoleRepository,
	banRepo repository.BanRepository,
	serverRepo repository.ServerRepository,
	hub ws.BroadcastAndManage,
	voiceKick VoiceServerLeaver,
	voiceProfile VoiceProfileSyncer,
	voiceSync VoiceStateSyncer,
	urlSigner FileURLSigner,
) MemberService {
	return &memberService{
		userRepo:     userRepo,
		roleRepo:     roleRepo,
		banRepo:      banRepo,
		serverRepo:   serverRepo,
		hub:          hub,
		voiceKick:    voiceKick,
		voiceProfile: voiceProfile,
		voiceSync:    voiceSync,
		urlSigner:    urlSigner,
	}
}

// GetAll returns the server's roster: two queries, regardless of how large the platform gets.
//
// It used to load every user on the platform and then ask IsMember and GetByUserIDAndServer about
// each one — 2N+1 queries for N platform users, paid on every server switch. The soft-delete
// filter now lives in the SQL, and the ordering (by username) comes from the query, as it did
// before when it was inherited from GetAll.
func (s *memberService) GetAll(ctx context.Context, serverID string) ([]models.MemberWithRoles, error) {
	users, err := s.userRepo.GetServerMembers(ctx, serverID)
	if err != nil {
		return nil, fmt.Errorf("failed to get server members: %w", err)
	}

	rolesByUser, err := s.roleRepo.GetByServerGroupedByUser(ctx, serverID)
	if err != nil {
		return nil, fmt.Errorf("failed to get roles for server %s: %w", serverID, err)
	}

	members := make([]models.MemberWithRoles, 0, len(users))
	for i := range users {
		m := models.ToMemberWithRoles(&users[i], rolesByUser[users[i].ID])
		m.AvatarURL = s.urlSigner.SignURLPtr(m.AvatarURL)
		members = append(members, m)
	}

	return members, nil
}

func (s *memberService) GetByID(ctx context.Context, serverID, userID string) (*models.MemberWithRoles, error) {
	// Active member only — deleted users return 404 (they're not part of the server's active roster).
	user, err := s.userRepo.GetActiveByID(ctx, userID)
	if err != nil {
		return nil, err
	}

	roles, err := s.roleRepo.GetByUserIDAndServer(ctx, userID, serverID)
	if err != nil {
		return nil, fmt.Errorf("failed to get roles for user: %w", err)
	}

	member := models.ToMemberWithRoles(user, roles)
	member.AvatarURL = s.urlSigner.SignURLPtr(member.AvatarURL)
	return &member, nil
}

func (s *memberService) UpdateProfile(ctx context.Context, userID string, req *models.UpdateProfileRequest) (*models.MemberWithRoles, error) {
	if err := req.Validate(); err != nil {
		return nil, fmt.Errorf("%w: %v", pkg.ErrBadRequest, err)
	}

	change := *req
	if change.Username != nil {
		user, err := s.userRepo.GetByID(ctx, userID)
		if err != nil {
			return nil, err
		}
		if strings.EqualFold(*change.Username, user.Username) {
			change.Username = nil
		} else if err := s.checkUsernameFree(ctx, userID, *change.Username); err != nil {
			return nil, err
		}
	}
	if change.AvatarURL != nil {
		// Lock avatar_url to a path the user actually owns. Without this gate
		// any caller of PATCH /users/me/profile could point their avatar at an
		// arbitrary /api/files/... URL — including private DM attachments —
		// and the server would happily sign and serve it on every egress.
		// Empty string clears the avatar; non-empty must be the canonical
		// /api/files/avatars/<userID>/... path the upload handler produces.
		clean, err := normalizeOwnAvatarURL(*change.AvatarURL, userID)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", pkg.ErrBadRequest, err)
		}
		change.AvatarURL = &clean
	}

	ctx, done := s.members.begin(ctx)
	defer done()
	user, err := s.userRepo.UpdateProfile(ctx, userID, &change)
	if err != nil {
		return nil, err
	}

	display := ""
	if user.DisplayName != nil {
		display = *user.DisplayName
	}
	avatar := ""
	if user.AvatarURL != nil {
		avatar = *user.AvatarURL
	}
	// Typing and voice joins carry the hub's cached profile; without this they show the old one
	// until the user reconnects.
	s.hub.SetUserInfo(userID, user.Username, display, avatar)
	// Keep the in-memory voice state fresh so a voice reconnect doesn't reload
	// the old (now-deleted) avatar. Live clients get the change via OpMemberUpdate below.
	if s.voiceProfile != nil {
		s.voiceProfile.UpdateUserProfile(userID, user.Username, display, avatar)
	}

	// Broadcast to all servers the user belongs to (not BroadcastToAll)
	member := models.ToMemberWithRoles(user, nil)
	member.AvatarURL = s.urlSigner.SignURLPtr(member.AvatarURL)
	servers, err := s.serverRepo.GetUserServers(ctx, userID)
	if err != nil {
		// The save stands; the servers catch up when they next read their members.
		log.Printf("[member] profile of %s saved but not announced: %v", userID, err)
	}
	for _, srv := range servers {
		s.hub.BroadcastToServer(srv.ID, ws.Event{
			Op:   ws.OpMemberUpdate,
			Data: &member,
		})
	}

	return &member, nil
}

// announceMember tells a server about one member as stored now. The caller holds the turn.
func (s *memberService) announceMember(ctx context.Context, op, serverID, userID string) (*models.MemberWithRoles, error) {
	member, err := s.GetByID(ctx, serverID, userID)
	if err != nil {
		return nil, err
	}
	s.hub.BroadcastToServer(serverID, ws.Event{Op: op, Data: member})
	return member, nil
}

func (s *memberService) Join(ctx context.Context, server *models.Server, userID string) error {
	ctx, done := s.members.begin(ctx)
	defer done()
	// Here and not only before: a ban can land while the join is on its way.
	banned, err := s.banRepo.Exists(ctx, server.ID, userID)
	if err != nil {
		return fmt.Errorf("failed to check ban: %w", err)
	}
	if banned {
		return fmt.Errorf("%w: banned from this server", pkg.ErrForbidden)
	}
	if err := s.serverRepo.AddMember(ctx, server.ID, userID); err != nil {
		if errors.Is(err, pkg.ErrAlreadyExists) {
			return errAlreadyMember
		}
		return err
	}

	// What was cached while they were outside says they may do nothing.
	if s.permInvalidator != nil {
		s.permInvalidator.InvalidateUserPermissions(userID)
	}
	s.hub.AddClientServerID(userID, server.ID)
	s.hub.BroadcastToUser(userID, ws.Event{Op: ws.OpServerCreate, Data: serverListItemSigned(s.urlSigner, server)})
	// Push in-progress voice participants so the newcomer sees active calls immediately.
	if s.voiceSync != nil {
		s.voiceSync.SyncServerStatesToUser(userID, server.ID)
	}
	if _, err := s.announceMember(ctx, ws.OpMemberJoin, server.ID, userID); err != nil {
		// The join stands; the others catch up when they next read the members.
		log.Printf("[member] %s joined %s but was not announced: %v", userID, server.ID, err)
	}
	return nil
}

func (s *memberService) Leave(ctx context.Context, serverID, userID string) error {
	ctx, done := s.members.begin(ctx)
	defer done()
	if err := s.serverRepo.RemoveMember(ctx, serverID, userID); err != nil {
		return fmt.Errorf("failed to remove member: %w", err)
	}
	s.afterRemoval(serverID, userID, leaveWhy{reason: models.VoiceLeaveLeftServer})
	return nil
}

func (s *memberService) checkUsernameFree(ctx context.Context, userID, username string) error {
	existing, err := s.userRepo.GetByUsername(ctx, username)
	if err == nil && existing.ID != userID {
		return fmt.Errorf("%w: username is already taken", pkg.ErrAlreadyExists)
	}
	if err != nil && !errors.Is(err, pkg.ErrNotFound) {
		return fmt.Errorf("failed to check username availability: %w", err)
	}
	banned, err := s.userRepo.IsUsernamePlatformBanned(ctx, username)
	if err != nil {
		return fmt.Errorf("failed to check username ban: %w", err)
	}
	if banned {
		return fmt.Errorf("%w: this username is not allowed", pkg.ErrForbidden)
	}
	return nil
}

func (s *memberService) ModifyRoles(ctx context.Context, serverID, actorID, targetID string, roleIDs []string) (*models.MemberWithRoles, error) {
	ctx, done := s.members.begin(ctx)
	defer done()
	actorRoles, err := s.roleRepo.GetByUserIDAndServer(ctx, actorID, serverID)
	if err != nil {
		return nil, fmt.Errorf("failed to get actor roles: %w", err)
	}
	actorMaxPos := models.HighestPosition(actorRoles)

	targetRoles, err := s.roleRepo.GetByUserIDAndServer(ctx, targetID, serverID)
	if err != nil {
		return nil, fmt.Errorf("failed to get target roles: %w", err)
	}
	targetMaxPos := models.HighestPosition(targetRoles)

	if models.HasOwnerRole(targetRoles) {
		return nil, fmt.Errorf("%w: cannot modify the server owner's roles", pkg.ErrForbidden)
	}

	if targetMaxPos >= actorMaxPos {
		return nil, fmt.Errorf("%w: cannot modify roles of a user with equal or higher role", pkg.ErrForbidden)
	}

	for _, roleID := range roleIDs {
		role, err := s.roleRepo.GetByID(ctx, roleID)
		if err != nil {
			return nil, fmt.Errorf("role %s not found: %w", roleID, err)
		}
		// IDOR guard: role IDs are globally unique, so a role from another server must
		// never be assignable here — otherwise its permission bits (e.g. Admin on a
		// position-0 role) leak into the target's effective perms (privilege escalation).
		if role.ServerID != serverID {
			return nil, fmt.Errorf("%w: role does not belong to this server", pkg.ErrForbidden)
		}
		if role.Position >= actorMaxPos {
			return nil, fmt.Errorf("%w: cannot assign role '%s' with equal or higher position", pkg.ErrForbidden, role.Name)
		}
	}

	// A role held by someone who is not a member still passes permission checks.
	isMember, err := s.serverRepo.IsMember(ctx, serverID, targetID)
	if err != nil {
		return nil, fmt.Errorf("failed to check membership: %w", err)
	}
	if !isMember {
		return nil, fmt.Errorf("%w: not a member of this server", pkg.ErrNotFound)
	}

	currentSet := make(map[string]bool, len(targetRoles))
	for _, r := range targetRoles {
		currentSet[r.ID] = true
	}

	targetSet := make(map[string]bool, len(roleIDs))
	for _, id := range roleIDs {
		targetSet[id] = true
	}

	// The user's role set changed: drop their stale cached perms so join/send gates see the new set
	// immediately, enforce it live if they're already in voice (S3), resync what they may see, and tell the server.
	// A write that landed stands even when a later one fails, so a failed save follows it too.
	followRoles := func() (*models.MemberWithRoles, error) {
		if s.permInvalidator != nil {
			s.permInvalidator.InvalidateUserPermissions(targetID)
		}
		if s.voiceEnforcer != nil {
			go s.voiceEnforcer.EnforceUserVoicePermissions(targetID)
			s.voiceEnforcer.ResyncUserVisibility(serverID, targetID)
		}
		return s.announceMember(ctx, ws.OpMemberUpdate, serverID, targetID)
	}
	written := false
	failed := func(err error) (*models.MemberWithRoles, error) {
		if written {
			if _, followErr := followRoles(); followErr != nil {
				log.Printf("[member] roles of %s in %s partly saved but not announced: %v", targetID, serverID, followErr)
			}
		}
		return nil, err
	}

	for _, id := range roleIDs {
		if !currentSet[id] {
			if err := s.roleRepo.AssignToUser(ctx, targetID, id, serverID); err != nil {
				return failed(fmt.Errorf("failed to assign role: %w", err))
			}
			written = true
		}
	}

	for _, r := range targetRoles {
		if !targetSet[r.ID] {
			if r.IsDefault {
				continue
			}
			if r.Position >= actorMaxPos {
				continue
			}
			if err := s.roleRepo.RemoveFromUser(ctx, targetID, r.ID); err != nil {
				return failed(fmt.Errorf("failed to remove role: %w", err))
			}
			written = true
		}
	}

	return followRoles()
}

func (s *memberService) Kick(ctx context.Context, serverID, actorID, targetID string) error {
	if actorID == targetID {
		return fmt.Errorf("%w: cannot kick yourself", pkg.ErrBadRequest)
	}

	ctx, done := s.members.begin(ctx)
	defer done()
	if err := s.checkHierarchy(ctx, serverID, actorID, targetID); err != nil {
		return err
	}

	if err := s.serverRepo.RemoveMember(ctx, serverID, targetID); err != nil {
		return fmt.Errorf("failed to kick user: %w", err)
	}

	s.afterRemoval(serverID, targetID, leaveWhy{reason: models.VoiceLeaveServerRemoved, actorID: actorID})
	return nil
}

func (s *memberService) Ban(ctx context.Context, serverID, actorID, targetID, reason string) error {
	if actorID == targetID {
		return fmt.Errorf("%w: cannot ban yourself", pkg.ErrBadRequest)
	}

	ctx, done := s.members.begin(ctx)
	defer done()
	if err := s.checkHierarchy(ctx, serverID, actorID, targetID); err != nil {
		return err
	}

	target, err := s.userRepo.GetByID(ctx, targetID)
	if err != nil {
		return fmt.Errorf("failed to get target user: %w", err)
	}

	ban := &models.Ban{
		ServerID: serverID,
		UserID:   targetID,
		Username: target.Username,
		Reason:   reason,
		BannedBy: actorID,
	}

	wasMember, err := s.serverRepo.BanMember(ctx, ban)
	if err != nil {
		return fmt.Errorf("failed to ban user: %w", err)
	}
	if wasMember {
		s.afterRemoval(serverID, targetID, leaveWhy{reason: models.VoiceLeaveServerRemoved, actorID: actorID})
	}
	return nil
}

// afterRemoval is what follows every removal: voice disconnect, WS broadcasts, subscription removal. The caller holds the
// turn. Order matters: broadcast before removing the subscription so the removed user receives the events.
func (s *memberService) afterRemoval(serverID, targetID string, why leaveWhy) {
	// Drop the removed user's cached permissions so a stale entry can't let them pass a
	// permission check in the ≤30s cache window after they're no longer a member (adjacent
	// to #6 — a kick/ban is a membership change too).
	if s.permInvalidator != nil {
		s.permInvalidator.InvalidateUserPermissions(targetID)
	}

	if s.voiceKick != nil {
		// This server's call only — a member removed here may be in a call on another server.
		s.voiceKick.DisconnectUserFromServer(targetID, serverID, why)
	}

	s.hub.BroadcastToServer(serverID, ws.Event{
		Op: ws.OpMemberLeave,
		Data: map[string]string{
			"server_id": serverID,
			"user_id":   targetID,
		},
	})

	s.hub.BroadcastToUser(targetID, ws.Event{
		Op:   ws.OpServerDelete,
		Data: map[string]string{"id": serverID},
	})

	s.hub.RemoveClientServerID(targetID, serverID)
}

func (s *memberService) Unban(ctx context.Context, serverID, userID string) error {
	return s.banRepo.Delete(ctx, serverID, userID)
}

func (s *memberService) GetBans(ctx context.Context, serverID string) ([]models.Ban, error) {
	return s.banRepo.GetAllByServer(ctx, serverID)
}

func (s *memberService) IsBanned(ctx context.Context, serverID, userID string) (bool, error) {
	return s.banRepo.Exists(ctx, serverID, userID)
}

func (s *memberService) checkHierarchy(ctx context.Context, serverID, actorID, targetID string) error {
	targetRoles, err := s.roleRepo.GetByUserIDAndServer(ctx, targetID, serverID)
	if err != nil {
		return fmt.Errorf("failed to get target roles: %w", err)
	}

	if models.HasOwnerRole(targetRoles) {
		return fmt.Errorf("%w: the server owner cannot be kicked or banned", pkg.ErrForbidden)
	}

	actorRoles, err := s.roleRepo.GetByUserIDAndServer(ctx, actorID, serverID)
	if err != nil {
		return fmt.Errorf("failed to get actor roles: %w", err)
	}

	return requireOutranks(actorRoles, targetRoles)
}

// requireOutranks is the role hierarchy shared by kick, ban and voice moderation: the actor's
// highest role must sit above the target's. Owner handling stays with each caller (its message).
func requireOutranks(actorRoles, targetRoles []models.Role) error {
	if models.HighestPosition(actorRoles) <= models.HighestPosition(targetRoles) {
		return fmt.Errorf("%w: insufficient role hierarchy", pkg.ErrForbidden)
	}
	return nil
}

// normalizeOwnAvatarURL accepts the avatar_url field from a profile update and
// either rejects it or returns a clean path safe to store. Rules:
//   - empty string → returns "" (caller clears AvatarURL)
//   - canonical own-avatar path produced by the upload handler
//     ("/api/files/avatars/<userID>/<filename>", optionally with ?exp=&sig=) →
//     returns the path with all query params stripped
//   - anything else → error
//
// The filename segment is percent-decoded before validation and run through the
// same files.ValidateSegment gate the locator uses on serve, so escaped slashes
// (%2F), backslashes, NULs, and ".." cannot land in the DB even though they
// would already be rejected at serve time. Without this normalization a profile
// update could store junk URLs that confuse later UI/validation passes.
//
// Without the prefix gate, a profile-update caller could point their avatar at
// any /api/files/... URL — including private message attachments — and the
// server would sign and serve it on every egress as if it were the user's own.
func normalizeOwnAvatarURL(raw, userID string) (string, error) {
	if raw == "" {
		return "", nil
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("avatar_url is unparseable")
	}
	// Must be a relative path on this origin — reject https://evil.example/...
	// or //attacker.example/... that would otherwise prefix-match.
	if u.Scheme != "" || u.Host != "" || u.Opaque != "" {
		return "", fmt.Errorf("avatar_url must be a relative path on this server")
	}
	prefix := "/api/files/avatars/" + userID + "/"
	// Use the parsed (un-escaped) Path so a literal "/" smuggled via %2F
	// would already appear here and fail the prefix check. EscapedPath() would
	// hide it. Either form is fine for the prefix because userID is ASCII.
	if !strings.HasPrefix(u.Path, prefix) {
		return "", fmt.Errorf("avatar_url must be uploaded via /api/users/me/avatar")
	}
	rest := u.Path[len(prefix):]
	// rest is already percent-decoded by url.Parse. Run it through the same
	// segment validator the locator applies on serve.
	if err := files.ValidateSegment(rest); err != nil {
		return "", fmt.Errorf("avatar_url has invalid filename: %v", err)
	}
	// DB stores the unsigned canonical path. Re-escape so the stored URL
	// matches what the upload handler writes (url.PathEscape on the filename).
	return "/api/files/avatars/" + userID + "/" + url.PathEscape(rest), nil
}
