package services

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
	"github.com/google/uuid"
)

// GroupDMMembership owns the transaction boundary for roster changes.
// Actor IDs must come from the authenticated session.
type GroupDMMembership struct {
	calls *GroupCalls
	db    *sql.DB
	repo  repository.GroupDMRepository
	hub   GroupDMPublisher
}

type GroupDMPublisher interface {
	BroadcastToUsers([]string, ws.Event)
}

func NewGroupDMMembership(db *sql.DB, repo repository.GroupDMRepository, hub GroupDMPublisher) *GroupDMMembership {
	return &GroupDMMembership{nil, db, repo, hub}
}

func (s *GroupDMMembership) List(ctx context.Context, actor, after string) (*models.GroupDMPage, error) {
	if len(after) > 64 {
		return nil, pkg.ErrBadRequest
	}
	return s.repo.List(ctx, actor, after)
}

func (s *GroupDMMembership) Get(ctx context.Context, actor, id string) (*models.GroupDM, error) {
	return s.repo.ForMember(ctx, id, actor)
}

// Send invalidations only. A removed member needs to refresh too, but must
// never receive the next roster or an invitee's details over the socket.
func syncGroupDMs(hub GroupDMPublisher, users []string) {
	if len(users) > 0 {
		hub.BroadcastToUsers(users, ws.Event{Op: ws.OpGroupDMSync})
	}
}

func rosterUsers(g *models.GroupDM) []string {
	ids := make([]string, 0, len(g.Members))
	for _, m := range g.Members {
		ids = append(ids, m.UserID)
	}
	return ids
}

// Create returns the current authorized snapshot on retry. Only the first
// successful request creates a roster, even if a response was lost.
func (s *GroupDMMembership) Create(ctx context.Context, actor string, req models.CreateGroupDMRequest) (*models.GroupDM, bool, error) {
	if err := req.Validate(); err != nil {
		return nil, false, fmt.Errorf("%w: %v", pkg.ErrBadRequest, err)
	}
	var group *models.GroupDM
	created := false
	err := database.WithTx(ctx, s.db, func(tx *sql.Tx) error {
		repo := repository.NewSQLiteGroupDMWriter(tx)
		id, err := repo.ReserveCreation(ctx, actor, req.ClientNonce)
		if err != nil {
			return err
		}
		if id == "" {
			id = uuid.NewString()
			if err := repo.Create(ctx, id, actor, strings.TrimSpace(req.Name), req.ClientNonce); err != nil {
				return err
			}
			if err := addGroupFriends(ctx, repo, id, actor, req.FriendIDs, true); err != nil {
				return err
			}
			created = true
		}
		group, err = repo.ForMember(ctx, id, actor)
		return err
	})
	if err != nil {
		return nil, false, fmt.Errorf("create group DM: %w", err)
	}
	if created {
		syncGroupDMs(s.hub, rosterUsers(group))
	}
	return group, created, nil
}

func addGroupFriends(ctx context.Context, repo repository.GroupDMWriter, groupID, actor string, friends []string, initial bool) error {
	seen := map[string]bool{actor: true}
	for _, id := range friends {
		if id == "" || seen[id] {
			return fmt.Errorf("%w: expected distinct friends", pkg.ErrBadRequest)
		}
		seen[id] = true
		if err := repo.AddFriend(ctx, groupID, actor, id, initial); err != nil {
			return err
		}
	}
	return nil
}

type rosterChange func(repo repository.GroupDMWriter, g *models.GroupDM, me models.GroupDMMember) error

// Pending users should only hear about a changed invitation.
type rosterEffects struct {
	leaving    bool
	additions  []string
	cancelFrom string
	rename     bool
}

func (s *GroupDMMembership) mutate(ctx context.Context, actor string, version models.GroupDMVersion, effects rosterEffects, change rosterChange) error {
	if version.GroupID == "" || version.MembershipID == "" || version.Revision < 1 {
		return pkg.ErrBadRequest
	}
	var recipients []string
	err := database.WithTx(ctx, s.db, func(tx *sql.Tx) error {
		repo := repository.NewSQLiteGroupDMWriter(tx)
		if err := repo.LockRoster(ctx, version.GroupID); err != nil {
			return err
		}
		g, err := repo.ForMember(ctx, version.GroupID, actor)
		if effects.leaving && errors.Is(err, pkg.ErrNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		me, ok := g.Member(actor)
		if !ok || me.ID != version.MembershipID || g.Revision != version.Revision {
			return pkg.ErrConflict
		}
		recipients = append(rosterUsers(g), effects.additions...)
		if effects.rename || effects.cancelFrom != "" {
			pending, err := repo.PendingUsers(ctx, g.ID, effects.cancelFrom)
			if err != nil {
				return err
			}
			recipients = append(recipients, pending...)
		}
		return change(repo, g, me)
	})
	if err == nil {
		syncGroupDMs(s.hub, recipients)
	}
	return err
}

func (s *GroupDMMembership) Add(ctx context.Context, actor string, version models.GroupDMVersion, friends []string) ([]string, error) {
	if len(friends) == 0 || len(friends) >= models.GroupDMMaxMembers {
		return nil, pkg.ErrBadRequest
	}
	invited := []string{}
	err := s.mutate(ctx, actor, version, rosterEffects{additions: friends}, func(repo repository.GroupDMWriter, g *models.GroupDM, me models.GroupDMMember) error {
		if g.OwnerID != actor && !me.IsAdmin {
			return pkg.ErrForbidden
		}
		if len(g.Members) >= models.GroupDMMaxMembers {
			return fmt.Errorf("%w: group full", pkg.ErrConflict)
		}
		seen := map[string]bool{}
		direct := []string{}
		for _, friend := range friends {
			if friend == "" || seen[friend] {
				return pkg.ErrBadRequest
			}
			seen[friend] = true
			if _, exists := g.Member(friend); exists {
				return pkg.ErrAlreadyExists
			}
			pending, err := repo.InviteReturning(ctx, g.ID, actor, friend)
			if err != nil {
				return err
			}
			if pending {
				invited = append(invited, friend)
			} else {
				direct = append(direct, friend)
			}
		}
		if len(g.Members)+len(direct) > models.GroupDMMaxMembers {
			return fmt.Errorf("%w: group full", pkg.ErrConflict)
		}
		if err := addGroupFriends(ctx, repo, g.ID, actor, direct, false); err != nil {
			return err
		}
		return repo.AdvanceRevision(ctx, g.ID)
	})
	if err != nil {
		return nil, err
	}
	return invited, nil
}

func (s *GroupDMMembership) SetAdmin(ctx context.Context, actor string, version models.GroupDMVersion, target string, admin bool) error {
	return s.mutate(ctx, actor, version, rosterEffects{cancelFrom: target}, func(repo repository.GroupDMWriter, g *models.GroupDM, me models.GroupDMMember) error {
		if actor != g.OwnerID || target == actor {
			return pkg.ErrForbidden
		}
		member, ok := g.Member(target)
		if !ok {
			return pkg.ErrNotFound
		}
		if member.IsAdmin == admin {
			return nil
		}
		if err := repo.SetAdmin(ctx, g.ID, member.ID, admin); err != nil {
			return err
		}
		return repo.AdvanceRevision(ctx, g.ID)
	})
}

func (s *GroupDMMembership) Transfer(ctx context.Context, actor string, version models.GroupDMVersion, target string) error {
	return s.mutate(ctx, actor, version, rosterEffects{cancelFrom: actor}, func(repo repository.GroupDMWriter, g *models.GroupDM, me models.GroupDMMember) error {
		if actor != g.OwnerID || target == actor {
			return pkg.ErrForbidden
		}
		if _, ok := g.Member(target); !ok {
			return pkg.ErrNotFound
		}
		if err := repo.Transfer(ctx, g.ID, target); err != nil {
			return err
		}
		return repo.AdvanceRevision(ctx, g.ID)
	})
}

func (s *GroupDMMembership) Remove(ctx context.Context, actor string, version models.GroupDMVersion, target string) error {
	var removed string
	err := s.mutate(ctx, actor, version, rosterEffects{cancelFrom: target}, func(repo repository.GroupDMWriter, g *models.GroupDM, me models.GroupDMMember) error {
		if target == g.OwnerID || target == actor || (actor != g.OwnerID && !me.IsAdmin) {
			return pkg.ErrForbidden
		}
		member, ok := g.Member(target)
		if !ok {
			return pkg.ErrNotFound
		}
		if actor != g.OwnerID && member.IsAdmin {
			return pkg.ErrForbidden
		}
		removed = member.ID
		return repo.Remove(ctx, g.ID, member.ID)
	})
	if err == nil {
		s.calls.membershipChanged(GroupActor{version.GroupID, target, removed}, true)
	}
	return err
}

func (s *GroupDMMembership) Leave(ctx context.Context, actor string, version models.GroupDMVersion) error {
	err := s.mutate(ctx, actor, version, rosterEffects{leaving: true, cancelFrom: actor}, func(repo repository.GroupDMWriter, g *models.GroupDM, me models.GroupDMMember) error {
		if g.OwnerID == actor && len(g.Members) > 1 {
			return fmt.Errorf("%w: transfer ownership first", pkg.ErrConflict)
		}
		if len(g.Members) > 1 {
			if err := repo.RememberDeparture(ctx, g.ID, actor); err != nil {
				return err
			}
		}
		return repo.Remove(ctx, g.ID, me.ID)
	})
	if err == nil {
		s.calls.membershipChanged(GroupActor{version.GroupID, actor, version.MembershipID}, true)
	}
	return err
}

func (s *GroupDMMembership) UpdateInfo(ctx context.Context, actor string, version models.GroupDMVersion, name, description string) error {
	name = strings.TrimSpace(name)
	description = strings.TrimSpace(description)
	if name == "" || utf8.RuneCountInString(name) > 100 || utf8.RuneCountInString(description) > 1000 ||
		strings.ContainsRune(name, 0) || strings.ContainsRune(description, 0) || !utf8.ValidString(name) || !utf8.ValidString(description) {
		return pkg.ErrBadRequest
	}
	return s.mutate(ctx, actor, version, rosterEffects{rename: true}, func(repo repository.GroupDMWriter, g *models.GroupDM, me models.GroupDMMember) error {
		if actor != g.OwnerID && !me.IsAdmin {
			return pkg.ErrForbidden
		}
		return repo.UpdateInfo(ctx, g.ID, name, description)
	})
}

func (s *GroupDMMembership) Respond(ctx context.Context, actor, inviteID string, accept bool) error {
	recipients := []string{actor}
	err := database.WithTx(ctx, s.db, func(tx *sql.Tx) error {
		repo := repository.NewSQLiteGroupDMWriter(tx)
		groupID, sender, err := repo.TakeInvitation(ctx, inviteID, actor)
		if err != nil || !accept {
			return err
		}
		// The sender's exact membership, role and friendship have to survive
		// until acceptance. Pending invitations never reserve seats.
		g, err := repo.ForMember(ctx, groupID, sender)
		if err != nil {
			return err
		}
		me, ok := g.Member(sender)
		if !ok || (sender != g.OwnerID && !me.IsAdmin) {
			return pkg.ErrForbidden
		}
		if len(g.Members) >= models.GroupDMMaxMembers {
			return pkg.ErrConflict
		}
		if err := repo.AllowReturn(ctx, groupID, actor); err != nil {
			return err
		}
		if err := repo.AddFriend(ctx, groupID, sender, actor, false); err != nil {
			return err
		}
		recipients = append(recipients, rosterUsers(g)...)
		return repo.AdvanceRevision(ctx, groupID)
	})
	if err == nil {
		syncGroupDMs(s.hub, recipients)
	}
	return err
}
