package services

import (
	"context"
	"fmt"
	"unicode/utf8"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
)

const (
	maxFoundPeople       = 8
	maxFriendSuggestions = 20
	// maxPeopleQuery is longer than any name.
	maxPeopleQuery = 64
)

// FriendFinderService helps a user find people to befriend.
type FriendFinderService interface {
	Search(ctx context.Context, userID, typed string) ([]models.FoundPerson, error)
	Suggest(ctx context.Context, userID string) ([]models.FriendSuggestion, error)
	Dismiss(ctx context.Context, userID, dismissedID string) error
}

type friendFinderService struct {
	finder    repository.FriendFinderRepository
	hub       ws.Broadcaster
	urlSigner FileURLSigner
}

func NewFriendFinderService(finder repository.FriendFinderRepository, hub ws.Broadcaster, urlSigner FileURLSigner) FriendFinderService {
	return &friendFinderService{finder: finder, hub: hub, urlSigner: urlSigner}
}

func (s *friendFinderService) Search(ctx context.Context, userID, typed string) ([]models.FoundPerson, error) {
	if utf8.RuneCountInString(typed) > maxPeopleQuery {
		return nil, fmt.Errorf("%w: search text is too long", pkg.ErrBadRequest)
	}
	people, err := s.finder.Search(ctx, userID, typed, maxFoundPeople)
	if err != nil {
		return nil, err
	}
	for i := range people {
		people[i].AvatarURL = s.urlSigner.SignURLPtr(people[i].AvatarURL)
	}
	return people, nil
}

func (s *friendFinderService) Suggest(ctx context.Context, userID string) ([]models.FriendSuggestion, error) {
	suggestions, err := s.finder.Suggest(ctx, userID, maxFriendSuggestions)
	if err != nil {
		return nil, err
	}
	for i := range suggestions {
		suggestions[i].AvatarURL = s.urlSigner.SignURLPtr(suggestions[i].AvatarURL)
	}
	return suggestions, nil
}

func (s *friendFinderService) Dismiss(ctx context.Context, userID, dismissedID string) error {
	if err := s.finder.Dismiss(ctx, userID, dismissedID); err != nil {
		return err
	}
	s.hub.BroadcastToUser(userID, ws.Event{
		Op:   ws.OpFriendSuggestionDismissed,
		Data: map[string]string{"user_id": dismissedID},
	})
	return nil
}
