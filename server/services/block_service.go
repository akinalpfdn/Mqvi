// Package services — BlockService: user blocking.
//
// Uses "blocked" status in the friendships table — no separate table.
// Block: delete existing friendship/request -> create "blocked" record.
// user_id = blocker, friend_id = target.
//
// Bidirectional enforcement: A->B block = mutual message block.
// IsBlocked checks both directions — used in DM send.
package services

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"

	"github.com/google/uuid"
)

// BlockService handles user blocking operations.
type BlockService interface {
	BlockUser(ctx context.Context, blockerID, targetID string) error
	UnblockUser(ctx context.Context, blockerID, targetID string) error
	ListBlocked(ctx context.Context, userID string) ([]models.FriendshipWithUser, error)
	// IsBlocked checks bidirectional block between two users. Also satisfies BlockChecker ISP.
	IsBlocked(ctx context.Context, userA, userB string) (bool, error)
}

// BlockChecker is a minimal ISP interface for block checks (used by dmService etc.).
type BlockChecker interface {
	IsBlocked(ctx context.Context, userA, userB string) (bool, error)
}

// CallEnder ends a call between two users, if there is one.
type CallEnder interface {
	EndCallBetween(userID, otherID string)
}

type blockService struct {
	friendRepo repository.FriendshipRepository
	userRepo   repository.UserRepository
	hub        ws.Broadcaster
	urlSigner  FileURLSigner
	calls      CallEnder
	relations  *Relations
}

func NewBlockService(
	friendRepo repository.FriendshipRepository,
	userRepo repository.UserRepository,
	hub ws.Broadcaster,
	urlSigner FileURLSigner,
	calls CallEnder,
	relations *Relations,
) BlockService {
	return &blockService{
		friendRepo: friendRepo,
		userRepo:   userRepo,
		calls:      calls,
		hub:        hub,
		urlSigner:  urlSigner,
		relations:  relations,
	}
}

func (s *blockService) BlockUser(ctx context.Context, blockerID, targetID string) error {
	if err := s.block(ctx, blockerID, targetID); err != nil {
		return err
	}

	// A call already ringing or running between them does not stop by itself: the media is peer
	// to peer and never passes the server again, so the blocked person could keep talking.
	s.calls.EndCallBetween(blockerID, targetID)
	return nil
}

func (s *blockService) block(ctx context.Context, blockerID, targetID string) error {
	if blockerID == targetID {
		return fmt.Errorf("%w: cannot block yourself", pkg.ErrBadRequest)
	}

	// Cannot block deleted/tombstone users — they're already inaccessible.
	if _, err := s.userRepo.GetActiveByID(ctx, targetID); err != nil {
		if errors.Is(err, pkg.ErrNotFound) {
			return fmt.Errorf("%w: user not found", pkg.ErrNotFound)
		}
		return fmt.Errorf("failed to look up user: %w", err)
	}

	ctx, done := s.relations.begin(ctx)
	defer done()

	// Each direction owns its own row: blocking back never deletes the other side's block,
	// so "their messages stay hidden" holds for both parties no matter who blocked last.
	now := time.Now().UTC()
	blocked := &models.Friendship{
		ID:        uuid.New().String(),
		UserID:    blockerID,
		FriendID:  targetID,
		Status:    models.FriendshipStatusBlocked,
		CreatedAt: now,
		UpdatedAt: now,
	}
	var ended bool
	if err := s.friendRepo.InTx(ctx, func(tx repository.FriendshipRepository) error {
		mine, err := tx.GetDirected(ctx, blockerID, targetID)
		if err != nil && !errors.Is(err, pkg.ErrNotFound) {
			return err
		}
		if mine != nil && mine.Status == models.FriendshipStatusBlocked {
			return fmt.Errorf("%w: user already blocked", pkg.ErrAlreadyExists)
		}
		if ended, err = tx.DeleteOpen(ctx, blockerID, targetID); err != nil {
			return err
		}
		if ended {
			if err := tx.Dismiss(ctx, blockerID, targetID); err != nil {
				return err
			}
		}
		return tx.Create(ctx, blocked)
	}); err != nil {
		return err
	}

	if ended {
		syncGroupDMs(s.hub, []string{blockerID, targetID})
		s.hub.BroadcastToUser(targetID, ws.Event{
			Op: ws.OpFriendRemove,
			Data: map[string]string{
				"user_id": blockerID,
			},
		})
	}

	s.relations.syncPresence(ctx, blockerID, targetID)

	// Notify both parties with one shape — user_id is always the blocker — so every device
	// of either side (blockStore.handleUserBlock) can tell which role it plays.
	blockEvent := ws.Event{
		Op: ws.OpUserBlock,
		Data: map[string]string{
			"user_id":         blockerID,
			"blocked_user_id": targetID,
		},
	}
	s.hub.BroadcastToUser(blockerID, blockEvent)
	s.hub.BroadcastToUser(targetID, blockEvent)

	return nil
}

// UnblockUser removes the caller's own block row. The other side's block, if any, survives.
func (s *blockService) UnblockUser(ctx context.Context, blockerID, targetID string) error {
	ctx, done := s.relations.begin(ctx)
	defer done()
	if err := s.friendRepo.InTx(ctx, func(tx repository.FriendshipRepository) error {
		mine, err := tx.GetDirected(ctx, blockerID, targetID)
		if err != nil && !errors.Is(err, pkg.ErrNotFound) {
			return err
		}
		if mine == nil || mine.Status != models.FriendshipStatusBlocked {
			return fmt.Errorf("%w: user is not blocked", pkg.ErrBadRequest)
		}
		return tx.Delete(ctx, mine.ID)
	}); err != nil {
		return err
	}

	// A conversation the two still have carries presence again, unless the other side blocks too.
	s.relations.syncPresence(ctx, blockerID, targetID)

	s.hub.BroadcastToUser(blockerID, ws.Event{
		Op: ws.OpUserUnblock,
		Data: map[string]string{
			"user_id":           blockerID,
			"unblocked_user_id": targetID,
		},
	})

	return nil
}

func (s *blockService) ListBlocked(ctx context.Context, userID string) ([]models.FriendshipWithUser, error) {
	blocked, err := s.friendRepo.ListBlocked(ctx, userID)
	if err != nil {
		return nil, err
	}

	if blocked == nil {
		blocked = []models.FriendshipWithUser{}
	}
	for i := range blocked {
		blocked[i].AvatarURL = s.urlSigner.SignURLPtr(blocked[i].AvatarURL)
	}
	return blocked, nil
}

// IsBlocked checks bidirectional block — true if A->B or B->A "blocked" exists.
func (s *blockService) IsBlocked(ctx context.Context, userA, userB string) (bool, error) {
	return s.friendRepo.IsBlocked(ctx, userA, userB)
}
