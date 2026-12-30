package services

import (
	"context"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"

	"github.com/google/uuid"
)

type FriendshipService interface {
	AreFriends(ctx context.Context, userA, userB string) (bool, error)
	SendRequest(ctx context.Context, senderID string, req *models.SendFriendRequestRequest) (*models.FriendshipWithUser, error)
	AcceptRequest(ctx context.Context, userID, requestID string) (*models.FriendshipWithUser, error)
	DeclineRequest(ctx context.Context, userID, requestID string) error
	RemoveFriend(ctx context.Context, userID, targetUserID string) error
	ListFriends(ctx context.Context, userID string) ([]models.FriendshipWithUser, error)
	ListRequests(ctx context.Context, userID string) (*FriendRequestsResponse, error)
	SetDMAcceptor(acceptor DMRequestAcceptor)
}

// DMRequestAcceptor is a minimal ISP interface for auto-accepting pending DMs.
type DMRequestAcceptor interface {
	AcceptPendingChannels(ctx context.Context, userA, userB string) error
}

type FriendRequestsResponse struct {
	Incoming []models.FriendshipWithUser `json:"incoming"`
	Outgoing []models.FriendshipWithUser `json:"outgoing"`
}

type friendshipService struct {
	friendRepo  repository.FriendshipRepository
	userRepo    repository.UserRepository
	hub         ws.Broadcaster
	dmAcceptor  DMRequestAcceptor
	urlSigner   FileURLSigner
	relations   *Relations
}

func NewFriendshipService(
	friendRepo repository.FriendshipRepository,
	userRepo repository.UserRepository,
	hub ws.Broadcaster,
	urlSigner FileURLSigner,
	relations *Relations,
) FriendshipService {
	return &friendshipService{
		friendRepo: friendRepo,
		userRepo:   userRepo,
		hub:        hub,
		urlSigner:  urlSigner,
		relations:  relations,
	}
}

func (s *friendshipService) SetDMAcceptor(acceptor DMRequestAcceptor) {
	s.dmAcceptor = acceptor
}

// AreFriends checks if two users have an accepted friendship. Satisfies FriendChecker ISP.
func (s *friendshipService) AreFriends(ctx context.Context, userA, userB string) (bool, error) {
	f, err := s.friendRepo.GetByPair(ctx, userA, userB)
	if err != nil {
		if errors.Is(err, pkg.ErrNotFound) {
			return false, nil
		}
		return false, err
	}
	return f.Status == models.FriendshipStatusAccepted, nil
}

func (s *friendshipService) SendRequest(ctx context.Context, senderID string, req *models.SendFriendRequestRequest) (*models.FriendshipWithUser, error) {
	if err := req.Validate(); err != nil {
		return nil, pkg.WithCode(fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error()), pkg.CodeFriendInvalidUsername)
	}

	// GetActiveByUsername — friend requests cannot target deleted/tombstone users.
	// Tombstone usernames are renamed to deleted_<id>; soft-deleted users keep their
	// username but should be invisible to social actions during recovery window.
	target, err := s.userRepo.GetActiveByUsername(ctx, req.Username)
	if err != nil {
		if errors.Is(err, pkg.ErrNotFound) {
			return nil, pkg.WithCode(fmt.Errorf("%w: user %q not found", pkg.ErrNotFound, req.Username), pkg.CodeFriendUserNotFound)
		}
		return nil, err
	}

	if senderID == target.ID {
		return nil, pkg.WithCode(fmt.Errorf("%w: cannot send friend request to yourself", pkg.ErrBadRequest), pkg.CodeFriendSelf)
	}
	sender, err := s.userRepo.GetByID(ctx, senderID)
	if err != nil {
		return nil, err
	}

	ctx, done := s.relations.begin(ctx)
	defer done()
	now := time.Now().UTC()
	friendship := &models.Friendship{
		ID:        uuid.New().String(),
		UserID:    senderID,
		FriendID:  target.ID,
		Status:    models.FriendshipStatusPending,
		CreatedAt: now,
		UpdatedAt: now,
	}
	var accepted *models.Friendship
	if err := s.friendRepo.InTx(ctx, func(tx repository.FriendshipRepository) error {
		// Mutual request: the other party already sent one -> auto-accept
		theirs, err := tx.GetDirected(ctx, target.ID, senderID)
		if err != nil && !errors.Is(err, pkg.ErrNotFound) {
			return err
		}
		existing, err := tx.GetByPair(ctx, senderID, target.ID)
		if errors.Is(err, pkg.ErrNotFound) {
			return tx.Create(ctx, friendship)
		}
		if err != nil {
			return err
		}
		switch existing.Status {
		case models.FriendshipStatusBlocked:
			// Don't reveal blocked state: the same answer, and the same code, as an unknown user.
			return pkg.WithCode(fmt.Errorf("%w: user %q not found", pkg.ErrNotFound, req.Username), pkg.CodeFriendUserNotFound)
		case models.FriendshipStatusAccepted:
			return pkg.WithCode(fmt.Errorf("%w: already friends with %s", pkg.ErrAlreadyExists, req.Username), pkg.CodeFriendAlreadyFriends)
		}
		if theirs == nil {
			return pkg.WithCode(fmt.Errorf("%w: friend request already sent to %s", pkg.ErrAlreadyExists, req.Username), pkg.CodeFriendRequestPending)
		}
		accepted, err = acceptPending(ctx, tx, theirs)
		return err
	}); err != nil {
		return nil, err
	}
	if accepted != nil {
		return s.announceAccepted(ctx, accepted, senderID)
	}
	s.tellOwnDevices(senderID)

	result := &models.FriendshipWithUser{
		ID:               friendship.ID,
		Status:           friendship.Status,
		CreatedAt:        friendship.CreatedAt,
		UserID:           target.ID,
		Username:         target.Username,
		DisplayName:      target.DisplayName,
		AvatarURL:        s.urlSigner.SignURLPtr(target.AvatarURL),
		UserStatus:       string(target.Status),
		UserCustomStatus: target.CustomStatus,
	}

	// Notify target
	s.hub.BroadcastToUser(target.ID, ws.Event{
		Op: ws.OpFriendRequestCreate,
		Data: models.FriendshipWithUser{
			ID:               friendship.ID,
			Status:           friendship.Status,
			CreatedAt:        friendship.CreatedAt,
			UserID:           sender.ID,
			Username:         sender.Username,
			DisplayName:      sender.DisplayName,
			AvatarURL:        s.urlSigner.SignURLPtr(sender.AvatarURL),
			UserStatus:       string(sender.Status),
			UserCustomStatus: sender.CustomStatus,
		},
	})

	return result, nil
}

// acceptPending turns a request into the one friendship there is between the two. Older versions could leave a second
// row beside it, from requests that crossed.
func acceptPending(ctx context.Context, tx repository.FriendshipRepository, request *models.Friendship) (*models.Friendship, error) {
	strongest, err := tx.GetByPair(ctx, request.UserID, request.FriendID)
	if err != nil {
		return nil, err
	}
	switch strongest.Status {
	case models.FriendshipStatusBlocked:
		return nil, fmt.Errorf("%w: friendship %s", pkg.ErrNotFound, request.ID)
	case models.FriendshipStatusAccepted:
		return strongest, tx.Delete(ctx, request.ID)
	}
	crossed, err := tx.GetDirected(ctx, request.FriendID, request.UserID)
	if err != nil && !errors.Is(err, pkg.ErrNotFound) {
		return nil, err
	}
	if crossed != nil {
		if err := tx.Delete(ctx, crossed.ID); err != nil {
			return nil, err
		}
	}
	return request, tx.UpdateStatus(ctx, request.ID, models.FriendshipStatusAccepted)
}

// announceAccepted tells everybody concerned of a new friendship and returns it as the one who accepted sees it.
// Called within the turn.
func (s *friendshipService) announceAccepted(ctx context.Context, existing *models.Friendship, acceptorID string) (*models.FriendshipWithUser, error) {
	s.tellOwnDevices(acceptorID)

	otherID := existing.UserID
	if otherID == acceptorID {
		otherID = existing.FriendID
	}
	// Friends see each other's presence with or without a shared server, and each live connection
	// loaded its peer list at connect — so a friendship made now has to be registered on them.
	s.relations.syncPresence(ctx, otherID, acceptorID)

	sender, senderErr := s.userRepo.GetByID(ctx, otherID)
	acceptor, acceptorErr := s.userRepo.GetByID(ctx, acceptorID)
	if err := errors.Join(senderErr, acceptorErr); err != nil {
		// The friendship is there all the same: let the other side read it.
		s.tellOwnDevices(otherID)
		return nil, err
	}

	// Notify original sender
	s.hub.BroadcastToUser(otherID, ws.Event{
		Op: ws.OpFriendRequestAccept,
		Data: models.FriendshipWithUser{
			ID:               existing.ID,
			Status:           models.FriendshipStatusAccepted,
			CreatedAt:        existing.CreatedAt,
			UserID:           acceptor.ID,
			Username:         acceptor.Username,
			DisplayName:      acceptor.DisplayName,
			AvatarURL:        s.urlSigner.SignURLPtr(acceptor.AvatarURL),
			UserStatus:       string(acceptor.Status),
			UserCustomStatus: acceptor.CustomStatus,
		},
	})

	// Auto-accept any pending DM requests between the two users
	if s.dmAcceptor != nil {
		if err := s.dmAcceptor.AcceptPendingChannels(ctx, otherID, acceptorID); err != nil {
			// The friendship stands; the message request stays for its receiver to answer.
			log.Printf("[friends] accept pending DMs of %s and %s: %v", otherID, acceptorID, err)
		}
	}

	return &models.FriendshipWithUser{
		ID:               existing.ID,
		Status:           models.FriendshipStatusAccepted,
		CreatedAt:        existing.CreatedAt,
		UserID:           sender.ID,
		Username:         sender.Username,
		DisplayName:      sender.DisplayName,
		AvatarURL:        s.urlSigner.SignURLPtr(sender.AvatarURL),
		UserStatus:       string(sender.Status),
		UserCustomStatus: sender.CustomStatus,
	}, nil
}

func (s *friendshipService) AcceptRequest(ctx context.Context, userID, requestID string) (*models.FriendshipWithUser, error) {
	ctx, done := s.relations.begin(ctx)
	defer done()
	var accepted *models.Friendship
	if err := s.friendRepo.InTx(ctx, func(tx repository.FriendshipRepository) error {
		request, err := tx.GetByID(ctx, requestID)
		if err != nil {
			return err
		}
		// Only the recipient can accept
		if request.FriendID != userID {
			return fmt.Errorf("%w: you can only accept requests sent to you", pkg.ErrForbidden)
		}
		if request.Status != models.FriendshipStatusPending {
			return fmt.Errorf("%w: request is not pending", pkg.ErrBadRequest)
		}
		accepted, err = acceptPending(ctx, tx, request)
		return err
	}); err != nil {
		return nil, err
	}
	return s.announceAccepted(ctx, accepted, userID)
}

// tellOwnDevices lets the user's other devices follow what they did on one. The events below go to the other side only.
func (s *friendshipService) tellOwnDevices(userID string) {
	s.hub.BroadcastToUser(userID, ws.Event{Op: ws.OpFriendsChanged})
}

// DeclineRequest declines or cancels a friend request. Both sender and recipient can do this.
func (s *friendshipService) DeclineRequest(ctx context.Context, userID, requestID string) error {
	ctx, done := s.relations.begin(ctx)
	defer done()
	var friendship *models.Friendship
	if err := s.friendRepo.InTx(ctx, func(tx repository.FriendshipRepository) error {
		var err error
		if friendship, err = tx.GetByID(ctx, requestID); err != nil {
			return err
		}
		if friendship.UserID != userID && friendship.FriendID != userID {
			return fmt.Errorf("%w: not your friend request", pkg.ErrForbidden)
		}
		if friendship.Status != models.FriendshipStatusPending {
			return fmt.Errorf("%w: request is not pending", pkg.ErrBadRequest)
		}
		if err := tx.Delete(ctx, requestID); err != nil {
			return err
		}
		// Turning somebody down is an answer to keep; taking one's own request back is not.
		if friendship.FriendID == userID {
			return tx.Dismiss(ctx, friendship.UserID, friendship.FriendID)
		}
		return nil
	}); err != nil {
		return err
	}
	s.tellOwnDevices(userID)

	// Notify the other party
	otherUserID := friendship.UserID
	if friendship.UserID == userID {
		otherUserID = friendship.FriendID
	}

	s.hub.BroadcastToUser(otherUserID, ws.Event{
		Op: ws.OpFriendRequestDecline,
		Data: map[string]string{
			"id":      requestID,
			"user_id": userID,
		},
	})

	return nil
}

func (s *friendshipService) RemoveFriend(ctx context.Context, userID, targetUserID string) error {
	ctx, done := s.relations.begin(ctx)
	defer done()
	if err := s.friendRepo.InTx(ctx, func(tx repository.FriendshipRepository) error {
		friendship, err := tx.GetByPair(ctx, userID, targetUserID)
		if err != nil {
			return err
		}
		if friendship.Status != models.FriendshipStatusAccepted {
			return fmt.Errorf("%w: not friends with this user", pkg.ErrBadRequest)
		}
		// A request left beside the friendship goes with it, or accepting it would bring the friendship back.
		if _, err := tx.DeleteOpen(ctx, userID, targetUserID); err != nil {
			return err
		}
		return tx.Dismiss(ctx, userID, targetUserID)
	}); err != nil {
		return err
	}
	s.tellOwnDevices(userID)

	// Removing the friendship also cancels outstanding group returns.
	syncGroupDMs(s.hub, []string{userID, targetUserID})
	// Without a conversation or a shared server nothing entitles them to each other's presence any more; withdraw it
	// now rather than at the next reconnect.
	s.relations.syncPresence(ctx, userID, targetUserID)

	s.hub.BroadcastToUser(targetUserID, ws.Event{
		Op: ws.OpFriendRemove,
		Data: map[string]string{
			"user_id": userID,
		},
	})

	return nil
}

func (s *friendshipService) ListFriends(ctx context.Context, userID string) ([]models.FriendshipWithUser, error) {
	friends, err := s.friendRepo.ListFriends(ctx, userID)
	if err != nil {
		return nil, err
	}

	if friends == nil {
		friends = []models.FriendshipWithUser{}
	}
	for i := range friends {
		friends[i].AvatarURL = s.urlSigner.SignURLPtr(friends[i].AvatarURL)
	}
	return friends, nil
}

func (s *friendshipService) ListRequests(ctx context.Context, userID string) (*FriendRequestsResponse, error) {
	incoming, err := s.friendRepo.ListIncoming(ctx, userID)
	if err != nil {
		return nil, err
	}

	outgoing, err := s.friendRepo.ListOutgoing(ctx, userID)
	if err != nil {
		return nil, err
	}

	if incoming == nil {
		incoming = []models.FriendshipWithUser{}
	}
	if outgoing == nil {
		outgoing = []models.FriendshipWithUser{}
	}
	for i := range incoming {
		incoming[i].AvatarURL = s.urlSigner.SignURLPtr(incoming[i].AvatarURL)
	}
	for i := range outgoing {
		outgoing[i].AvatarURL = s.urlSigner.SignURLPtr(outgoing[i].AvatarURL)
	}

	return &FriendRequestsResponse{
		Incoming: incoming,
		Outgoing: outgoing,
	}, nil
}
