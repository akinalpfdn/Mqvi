package services

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/google/uuid"
)

// GroupDMMembership owns the transaction boundary for roster changes.
// Actor IDs must come from the authenticated session.
type GroupDMMembership struct{ db *sql.DB }

func NewGroupDMMembership(db *sql.DB) *GroupDMMembership { return &GroupDMMembership{db} }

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
			if err := addGroupFriends(ctx, repo, id, actor, req.FriendIDs); err != nil {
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
	return group, created, nil
}

func addGroupFriends(ctx context.Context, repo repository.GroupDMWriter, groupID, actor string, friends []string) error {
	seen := map[string]bool{actor: true}
	for _, id := range friends {
		if id == "" || seen[id] {
			return fmt.Errorf("%w: expected distinct friends", pkg.ErrBadRequest)
		}
		seen[id] = true
		if err := repo.AddFriend(ctx, groupID, actor, id); err != nil {
			return err
		}
	}
	return nil
}

type rosterChange func(repo repository.GroupDMWriter, g *models.GroupDM, me models.GroupDMMember) error

func (s *GroupDMMembership) mutate(ctx context.Context, actor string, version models.GroupDMVersion, leaving bool, change rosterChange) error {
	if version.GroupID == "" || version.MembershipID == "" || version.Revision < 1 {
		return pkg.ErrBadRequest
	}
	return database.WithTx(ctx, s.db, func(tx *sql.Tx) error {
		repo := repository.NewSQLiteGroupDMWriter(tx)
		if err := repo.LockRoster(ctx, version.GroupID); err != nil {
			return err
		}
		g, err := repo.ForMember(ctx, version.GroupID, actor)
		if leaving && errors.Is(err, pkg.ErrNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		me, ok := g.Member(actor)
		if !ok || me.ID != version.MembershipID || g.Revision != version.Revision {
			return pkg.ErrConflict
		}
		return change(repo, g, me)
	})
}

func (s *GroupDMMembership) Add(ctx context.Context, actor string, version models.GroupDMVersion, friends []string) error {
	if len(friends) == 0 || len(friends) >= models.GroupDMMaxMembers {
		return pkg.ErrBadRequest
	}
	return s.mutate(ctx, actor, version, false, func(repo repository.GroupDMWriter, g *models.GroupDM, me models.GroupDMMember) error {
		if g.OwnerID != actor && !me.IsAdmin {
			return pkg.ErrForbidden
		}
		if len(g.Members)+len(friends) > models.GroupDMMaxMembers {
			return fmt.Errorf("%w: group full", pkg.ErrConflict)
		}
		for _, friend := range friends {
			if _, exists := g.Member(friend); exists {
				return pkg.ErrAlreadyExists
			}
		}
		if err := addGroupFriends(ctx, repo, g.ID, actor, friends); err != nil {
			return err
		}
		return repo.AdvanceRevision(ctx, g.ID)
	})
}

func (s *GroupDMMembership) SetAdmin(ctx context.Context, actor string, version models.GroupDMVersion, target string, admin bool) error {
	return s.mutate(ctx, actor, version, false, func(repo repository.GroupDMWriter, g *models.GroupDM, me models.GroupDMMember) error {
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
	return s.mutate(ctx, actor, version, false, func(repo repository.GroupDMWriter, g *models.GroupDM, me models.GroupDMMember) error {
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
	return s.mutate(ctx, actor, version, false, func(repo repository.GroupDMWriter, g *models.GroupDM, me models.GroupDMMember) error {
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
		return repo.Remove(ctx, g.ID, member.ID)
	})
}

func (s *GroupDMMembership) Leave(ctx context.Context, actor string, version models.GroupDMVersion) error {
	return s.mutate(ctx, actor, version, true, func(repo repository.GroupDMWriter, g *models.GroupDM, me models.GroupDMMember) error {
		if g.OwnerID == actor && len(g.Members) > 1 {
			return fmt.Errorf("%w: transfer ownership first", pkg.ErrConflict)
		}
		return repo.Remove(ctx, g.ID, me.ID)
	})
}
