package services

import (
	"context"
	"fmt"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
)

type CategoryService interface {
	GetAllByServer(ctx context.Context, serverID string) ([]models.Category, error)
	Create(ctx context.Context, serverID string, req *models.CreateCategoryRequest) (*models.Category, error)
	Update(ctx context.Context, serverID string, id string, req *models.UpdateCategoryRequest) (*models.Category, error)
	Delete(ctx context.Context, serverID string, id string) error
	Reorder(ctx context.Context, serverID string, items []models.PositionUpdate) ([]models.Category, error)
}

type categoryService struct {
	categoryRepo repository.CategoryRepository
	hub          ws.Broadcaster
	saves        saveOrder
}

func NewCategoryService(
	categoryRepo repository.CategoryRepository,
	hub ws.Broadcaster,
) CategoryService {
	return &categoryService{
		categoryRepo: categoryRepo,
		hub:          hub,
	}
}

func (s *categoryService) GetAllByServer(ctx context.Context, serverID string) ([]models.Category, error) {
	return s.categoryRepo.GetAllByServer(ctx, serverID)
}

func (s *categoryService) Create(ctx context.Context, serverID string, req *models.CreateCategoryRequest) (*models.Category, error) {
	if err := req.Validate(); err != nil {
		return nil, fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error())
	}

	maxPos, err := s.categoryRepo.GetMaxPosition(ctx, serverID)
	if err != nil {
		return nil, fmt.Errorf("failed to get max position: %w", err)
	}

	category := &models.Category{
		ServerID: serverID,
		Name:     req.Name,
		Position: maxPos + 1,
	}

	if err := s.categoryRepo.Create(ctx, category); err != nil {
		return nil, fmt.Errorf("failed to create category: %w", err)
	}

	s.hub.BroadcastToServer(serverID, ws.Event{
		Op:   ws.OpCategoryCreate,
		Data: category,
	})

	return category, nil
}

func (s *categoryService) Update(ctx context.Context, serverID string, id string, req *models.UpdateCategoryRequest) (*models.Category, error) {
	if err := req.Validate(); err != nil {
		return nil, fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error())
	}

	// The read too: it is what everyone is told.
	ctx, done := s.saves.begin(ctx)
	defer done()
	category, err := s.categoryRepo.GetByID(ctx, id)
	if err != nil {
		return nil, err
	}
	// IDOR guard: the category must belong to the route's server.
	if category == nil || category.ServerID != serverID {
		return nil, fmt.Errorf("%w: category does not belong to this server", pkg.ErrForbidden)
	}

	if req.Name != nil {
		category.Name = *req.Name
	}

	if err := s.categoryRepo.Update(ctx, category); err != nil {
		return nil, err
	}

	s.hub.BroadcastToServer(serverID, ws.Event{
		Op:   ws.OpCategoryUpdate,
		Data: category,
	})

	return category, nil
}

func (s *categoryService) Reorder(ctx context.Context, serverID string, items []models.PositionUpdate) ([]models.Category, error) {
	if len(items) == 0 {
		return nil, fmt.Errorf("%w: items cannot be empty", pkg.ErrBadRequest)
	}

	// IDOR guard: the reordered category IDs come from the request body — every one
	// must belong to the route's server.
	for _, item := range items {
		cat, err := s.categoryRepo.GetByID(ctx, item.ID)
		if err != nil {
			return nil, err
		}
		if cat == nil || cat.ServerID != serverID {
			return nil, fmt.Errorf("%w: category does not belong to this server", pkg.ErrForbidden)
		}
	}

	if err := s.categoryRepo.UpdatePositions(ctx, items); err != nil {
		return nil, fmt.Errorf("failed to update category positions: %w", err)
	}

	s.hub.BroadcastToServer(serverID, ws.Event{
		Op:   ws.OpCategoryReorder,
		Data: nil,
	})

	categories, err := s.categoryRepo.GetAllByServer(ctx, serverID)
	if err != nil {
		return nil, fmt.Errorf("failed to reload categories after reorder: %w", err)
	}

	return categories, nil
}

func (s *categoryService) Delete(ctx context.Context, serverID string, id string) error {
	// IDOR guard: the category must belong to the route's server.
	category, err := s.categoryRepo.GetByID(ctx, id)
	if err != nil {
		return err
	}
	if category == nil || category.ServerID != serverID {
		return fmt.Errorf("%w: category does not belong to this server", pkg.ErrForbidden)
	}

	if err := s.categoryRepo.Delete(ctx, id); err != nil {
		return err
	}

	s.hub.BroadcastToServer(serverID, ws.Event{
		Op:   ws.OpCategoryDelete,
		Data: map[string]string{"id": id},
	})

	return nil
}
