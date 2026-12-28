package services

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"mime/multipart"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
	"github.com/google/uuid"
)

type GroupPush interface {
	NotifyGroup(user, group, membership string, eligible func(context.Context) (bool, error))
}

type GroupChat struct {
	calls   *GroupCalls
	db      *sql.DB
	hub     GroupDMPublisher
	push    GroupPush
	uploads UploadPipeline
	maxFile int64
	storage StorageService
}

func NewGroupChat(db *sql.DB, hub GroupDMPublisher, push GroupPush, uploads UploadPipeline, maxFile int64, storage StorageService) *GroupChat {
	return &GroupChat{nil, db, hub, push, uploads, maxFile, storage}
}

// An operation queued before departure cannot act on a new membership.
// Roster revisions may advance independently of message sends.
type GroupActor struct{ Group, User, Membership string }

func (s *GroupChat) History(ctx context.Context, user, group string, q models.GroupPageQuery) (*models.GroupHistory, error) {
	if q.After < 0 || q.Before < 0 || q.After > 0 && q.Before > 0 || len(q.Search) > 256 || strings.ContainsRune(q.Search, 0) {
		return nil, pkg.ErrBadRequest
	}
	var out models.GroupHistory
	err := database.InReadTx(ctx, s.db, func(tx *sql.Tx) error {
		g, err := repository.NewSQLiteGroupDMWriter(tx).ForMember(ctx, group, user)
		if err != nil {
			return err
		}
		me, _ := g.Member(user)
		out.MembershipID = me.ID
		return repository.NewGroupMessages(tx).Page(ctx, group, q, &out)
	})
	if err != nil {
		return nil, err
	}
	return &out, nil
}

type chatChange func(repository.GroupMessages, *models.GroupDM, models.GroupDMMember) (bool, error)

func (s *GroupChat) change(ctx context.Context, a GroupActor, fn chatChange) error {
	return s.changeAndNotify(ctx, a, ws.Event{Op: ws.OpGroupDMChanged, Data: a.Group}, fn)
}

func (s *GroupChat) changeAndNotify(ctx context.Context, a GroupActor, event ws.Event, fn chatChange) error {
	if a.User == "" || a.Group == "" || a.Membership == "" {
		return pkg.ErrBadRequest
	}
	var notify []string
	err := database.WithTx(ctx, s.db, func(tx *sql.Tx) error {
		roster := repository.NewSQLiteGroupDMWriter(tx)
		if err := roster.LockRoster(ctx, a.Group); err != nil {
			return err
		}
		g, err := roster.ForMember(ctx, a.Group, a.User)
		if err != nil {
			return err
		}
		me, ok := g.Member(a.User)
		if !ok || me.ID != a.Membership {
			return pkg.ErrConflict
		}
		changed, err := fn(repository.NewGroupMessages(tx), g, me)
		if changed {
			notify = rosterUsers(g)
		}
		return err
	})
	if err == nil && len(notify) > 0 {
		// Only the reader's devices need the new unread count. Keep the
		// original receipt hint for older clients and omit actor details.
		if event.ReceiptsOnly && !event.ThreadOnly {
			s.hub.BroadcastToUsers([]string{a.User}, event)
			notify = slices.DeleteFunc(notify, func(id string) bool { return id == a.User })
			event.ThreadOnly = true
		}
		if len(notify) != 0 {
			s.hub.BroadcastToUsers(notify, event)
		}
	}
	return err
}

func (s *GroupChat) Send(ctx context.Context, user, group string, req models.SendGroupMessage, headers []*multipart.FileHeader) (*models.GroupMessage, bool, error) {
	check := models.CreateDMMessageRequest{ClientNonce: req.ClientNonce, Content: req.Content, HasFiles: len(headers) > 0, StickerID: req.StickerID}
	if req.ClientNonce == "" || len(req.ReplyTo) > 64 || strings.ContainsRune(req.Content, 0) || !utf8.ValidString(req.Content) || check.Validate() != nil {
		return nil, false, pkg.ErrBadRequest
	}
	req.Content = check.Content
	actor := GroupActor{group, user, req.MembershipID}
	id := uuid.NewString()
	var files []models.GroupAttachment
	var out models.GroupMessage
	var audience []models.GroupDMMember
	created := false
	if len(headers) > 0 {
		// Reject outsiders and retries before scanning. Repeat both checks after
		// slow file I/O, under the same writer lock as the insert.
		err := database.InReadTx(ctx, s.db, func(tx *sql.Tx) error {
			g, err := repository.NewSQLiteGroupDMWriter(tx).ForMember(ctx, group, user)
			if err != nil {
				return err
			}
			if me, ok := g.Member(user); !ok || me.ID != actor.Membership {
				return pkg.ErrConflict
			}
			repo := repository.NewGroupMessages(tx)
			prev, err := repo.RetryID(ctx, group, user, req.ClientNonce)
			if err != nil || prev == "" {
				return err
			}
			out, err = repo.Get(ctx, group, prev)
			return err
		})
		if err != nil {
			return nil, false, err
		}
		if out.ID != "" {
			return &out, false, nil
		}
		bytes, err := s.groupFileBytes(headers)
		if err != nil {
			return nil, false, err
		}
		if err := s.storage.Reserve(ctx, user, bytes); err != nil {
			return nil, false, err
		}
		defer func() {
			if !created {
				cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
				defer cancel()
				if err := s.storage.Release(cleanup, user, bytes); err != nil {
					log.Printf("[group-dm] failed to release %d bytes of storage quota for user %s: %v", bytes, user, err)
				}
				for _, f := range files {
					s.uploads.DeleteFromURL(f.FileURL)
				}
			}
		}()
		files, err = s.storeGroupFiles(ctx, id, headers)
		if err != nil {
			return nil, false, err
		}
	}
	event := ws.Event{Op: ws.OpGroupDMChanged, Data: group, AppendOnly: true}
	err := s.changeAndNotify(ctx, actor, event, func(repo repository.GroupMessages, g *models.GroupDM, _ models.GroupDMMember) (bool, error) {
		prev, err := repo.RetryID(ctx, group, user, req.ClientNonce)
		if err != nil {
			return false, err
		}
		if prev != "" {
			out, err = repo.Get(ctx, group, prev)
			return false, err
		}
		if req.ReplyTo != "" {
			target, err := repo.Get(ctx, group, req.ReplyTo)
			if err != nil {
				return false, err
			}
			if target.Kind != "message" {
				return false, pkg.ErrBadRequest
			}
		}
		if err := repo.Insert(ctx, group, user, id, req, files); err != nil {
			return false, err
		}
		out, err = repo.Get(ctx, group, id)
		audience = g.Members
		return true, err
	})
	if err != nil {
		return nil, false, err
	}
	created = out.ID == id
	if created && s.push != nil {
		for _, m := range audience {
			if m.UserID == user {
				continue
			}
			s.push.NotifyGroup(m.UserID, group, m.ID, func(ctx context.Context) (bool, error) {
				return repository.GroupPushEligible(ctx, s.db, m.ID, m.UserID, group, id)
			})
		}
	}
	return &out, created, nil
}

func (s *GroupChat) Edit(ctx context.Context, a GroupActor, id, content string) error {
	check := models.UpdateDMMessageRequest{Content: content}
	if !utf8.ValidString(content) || strings.ContainsRune(content, 0) || check.Validate() != nil {
		return pkg.ErrBadRequest
	}
	return s.change(ctx, a, func(repo repository.GroupMessages, _ *models.GroupDM, _ models.GroupDMMember) (bool, error) {
		m, err := repo.Get(ctx, a.Group, id)
		if err != nil {
			return false, err
		}
		if m.UserID != a.User || m.Kind != "message" {
			return false, pkg.ErrForbidden
		}
		if m.Sticker != nil {
			return false, errStickerEdit()
		}
		return true, repo.Edit(ctx, id, check.Content)
	})
}

func (s *GroupChat) Delete(ctx context.Context, a GroupActor, id string) error {
	return s.change(ctx, a, func(repo repository.GroupMessages, _ *models.GroupDM, _ models.GroupDMMember) (bool, error) {
		m, err := repo.Get(ctx, a.Group, id)
		if err != nil {
			return false, err
		}
		if m.UserID != a.User || m.Kind != "message" {
			return false, pkg.ErrForbidden
		}
		return true, repo.Delete(ctx, id)
	})
}

func (s *GroupChat) Pin(ctx context.Context, a GroupActor, id string, pin bool) error {
	return s.change(ctx, a, func(repo repository.GroupMessages, g *models.GroupDM, me models.GroupDMMember) (bool, error) {
		if g.OwnerID != a.User && !me.IsAdmin {
			return false, pkg.ErrForbidden
		}
		m, err := repo.Get(ctx, a.Group, id)
		if err != nil {
			return false, err
		}
		if m.Kind != "message" {
			return false, pkg.ErrBadRequest
		}
		if m.Pinned == pin {
			return false, nil
		}
		return true, repo.Pin(ctx, id, pin)
	})
}

func (s *GroupChat) React(ctx context.Context, a GroupActor, id, emoji string, add bool) error {
	emoji = strings.TrimSpace(emoji)
	if emoji == "" || len(emoji) > 128 || strings.ContainsRune(emoji, 0) || !utf8.ValidString(emoji) {
		return pkg.ErrBadRequest
	}
	return s.change(ctx, a, func(repo repository.GroupMessages, _ *models.GroupDM, me models.GroupDMMember) (bool, error) {
		m, err := repo.Get(ctx, a.Group, id)
		if err != nil {
			return false, err
		}
		if m.Kind != "message" {
			return false, pkg.ErrBadRequest
		}
		count := 0
		for _, r := range m.Reactions {
			if r.UserID == a.User {
				if r.Emoji == emoji && add {
					return false, nil
				}
				count++
			}
		}
		if add && count >= 10 {
			return false, fmt.Errorf("%w: too many reactions", pkg.ErrBadRequest)
		}
		return true, repo.React(ctx, id, me.ID, emoji, add)
	})
}

func (s *GroupChat) Acknowledge(ctx context.Context, a GroupActor, id string, read bool) error {
	event := ws.Event{Op: ws.OpGroupDMChanged, Data: a.Group, ReceiptsOnly: true, ThreadOnly: !read}
	return s.changeAndNotify(ctx, a, event, func(repo repository.GroupMessages, _ *models.GroupDM, me models.GroupDMMember) (bool, error) {
		m, err := repo.Get(ctx, a.Group, id)
		if err != nil {
			return false, err
		}
		return repo.Acknowledge(ctx, me.ID, m.Seq, read)
	})
}

func (s *GroupChat) Mute(ctx context.Context, a GroupActor, mute bool) error {
	err := s.change(ctx, a, func(repo repository.GroupMessages, _ *models.GroupDM, me models.GroupDMMember) (bool, error) {
		return false, repo.Mute(ctx, me.ID, mute)
	})
	if err == nil && mute {
		s.calls.membershipChanged(a, false)
	}
	if err == nil {
		s.hub.BroadcastToUsers([]string{a.User}, ws.Event{Op: ws.OpGroupDMChanged, Data: a.Group})
	}
	return err
}

func (s *GroupChat) DeleteAsModerator(ctx context.Context, id string) error {
	var users []string
	err := database.WithTx(ctx, s.db, func(tx *sql.Tx) error {
		var err error
		users, err = repository.NewGroupMessages(tx).Moderate(ctx, id)
		return err
	})
	if err == nil {
		syncGroupDMs(s.hub, users)
	}
	return err
}
