// Package services — ephemeral voice channel chat.
// Access is gated to users currently in the target voice channel. The entire
// chat (DB rows + on-disk attachment files) is wiped via CleanupChannel when
// the last participant leaves (called from voiceService.stopChannelTimerLocked).
package services

import (
	"context"
	"fmt"
	"hash/maphash"
	"log"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
)

type VoiceChannelMembershipChecker interface {
	VoiceChatSession(channelID string) (int64, []string)
}

type VoiceMessageService interface {
	SetReaction(ctx context.Context, userID, channelID, messageID, emoji string, active bool) ([]models.ReactionGroup, error)
	CanManage(ctx context.Context, userID, channelID string) bool
	Create(ctx context.Context, userID, channelID string, req *models.CreateVoiceMessageRequest) (*models.VoiceMessage, error)
	List(ctx context.Context, userID, channelID string, before int64, limit int) ([]models.VoiceMessage, error)
	Update(ctx context.Context, userID, channelID, messageID string, req *models.UpdateVoiceMessageRequest) (*models.VoiceMessage, error)
	Delete(ctx context.Context, userID, channelID, messageID string) error
	// DeleteAsModerator removes a voice-chat message for platform moderation; no membership check.
	DeleteAsModerator(ctx context.Context, messageID string) error
	Session(userID, channelID string) (int64, error)
	DiscardFiles(attachments []models.VoiceMessageAttachment)
	// CleanupChannel wipes every message + attachment file for a channel. Called on N→0.
	CleanupChannel(ctx context.Context, channelID string, session int64)
}

type voiceMessageService struct {
	// Serialize writes and publication per room without holding the voice state lock
	// across I/O. Stripes bound memory even when channels are repeatedly created.
	writes          [128]sync.Mutex
	seed            maphash.Seed
	repo            repository.VoiceMessageRepository
	permissions     ChannelPermResolver
	voiceMembership VoiceChannelMembershipChecker
	hub             ws.Broadcaster
	urlSigner       FileURLSigner
	fileDeleter     FileDeleter
}

func NewVoiceMessageService(
	repo repository.VoiceMessageRepository,
	voiceMembership VoiceChannelMembershipChecker,
	hub ws.Broadcaster,
	urlSigner FileURLSigner,
	fileDeleter FileDeleter,
	permissions ChannelPermResolver,
) VoiceMessageService {
	return &voiceMessageService{
		seed: maphash.MakeSeed(), repo: repo,
		permissions:     permissions,
		voiceMembership: voiceMembership,
		hub:             hub,
		urlSigner:       urlSigner,
		fileDeleter:     fileDeleter,
	}
}

func (s *voiceMessageService) Session(userID, channelID string) (int64, error) {
	session, users := s.voiceMembership.VoiceChatSession(channelID)
	if session == 0 || !slices.Contains(users, userID) {
		return 0, fmt.Errorf("%w: not currently in voice channel", pkg.ErrForbidden)
	}
	return session, nil
}

func (s *voiceMessageService) roomLock(channel string) *sync.Mutex {
	return &s.writes[maphash.String(s.seed, channel)%uint64(len(s.writes))]
}

func (s *voiceMessageService) Create(ctx context.Context, userID, channelID string, req *models.CreateVoiceMessageRequest) (*models.VoiceMessage, error) {
	lock := s.roomLock(channelID)
	lock.Lock()
	defer lock.Unlock()
	if err := req.Validate(); err != nil {
		return nil, fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error())
	}
	session, err := s.Session(userID, channelID)
	if err != nil {
		return nil, err
	}

	if req.SessionStart != session {
		return nil, pkg.ErrConflict
	}
	if req.ReplyToID != nil {
		parent, err := s.repo.GetByID(ctx, *req.ReplyToID)
		if err != nil {
			return nil, err
		}
		if parent.ChannelID != channelID || parent.SessionStart != session {
			return nil, pkg.ErrNotFound
		}
	}
	var contentPtr *string
	if req.Content != "" {
		contentPtr = &req.Content
	}
	msg := &models.VoiceMessage{
		SessionStart: session,
		ChannelID:    channelID,
		UserID:       userID,
		Content:      contentPtr,
		ReplyToID:    req.ReplyToID,
	}
	msg.Attachments = req.Attachments
	full, err := s.repo.CreateComplete(ctx, msg)
	if err != nil {
		return nil, fmt.Errorf("create voice message: %w", err)
	}
	full.Attachments = s.signAttachments(full.Attachments)
	s.broadcastToParticipants(full, ws.Event{Op: ws.OpVoiceMessageCreate, Data: full})
	return full, nil
}

func (s *voiceMessageService) List(ctx context.Context, userID, channelID string, before int64, limit int) ([]models.VoiceMessage, error) {
	session, err := s.Session(userID, channelID)
	if err != nil {
		return nil, err
	}
	msgs, err := s.repo.GetByChannelID(ctx, channelID, session, before, limit)
	if err != nil {
		return nil, err
	}
	if err := s.enrich(ctx, msgs); err != nil {
		return nil, err
	}
	if msgs == nil {
		msgs = []models.VoiceMessage{}
	}
	return msgs, nil
}

func (s *voiceMessageService) Update(ctx context.Context, userID, channelID, messageID string, req *models.UpdateVoiceMessageRequest) (*models.VoiceMessage, error) {
	lock := s.roomLock(channelID)
	lock.Lock()
	defer lock.Unlock()
	if err := req.Validate(); err != nil {
		return nil, fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error())
	}
	existing, err := s.repo.GetByID(ctx, messageID)
	if err != nil {
		return nil, err
	}
	if existing.ChannelID != channelID {
		return nil, pkg.ErrNotFound
	}
	if existing.UserID != userID {
		return nil, fmt.Errorf("%w: cannot edit another user's message", pkg.ErrForbidden)
	}
	session, err := s.Session(userID, channelID)
	if err != nil {
		return nil, err
	}
	if existing.SessionStart != session {
		return nil, pkg.ErrNotFound
	}
	if err := s.repo.UpdateContent(ctx, messageID, req.Content); err != nil {
		return nil, err
	}
	updated, err := s.repo.GetByID(ctx, messageID)
	if err != nil {
		return nil, fmt.Errorf("reload voice message after update: %w", err)
	}
	msgs := []models.VoiceMessage{*updated}
	if err := s.enrich(ctx, msgs); err != nil {
		return nil, err
	}
	updated = &msgs[0]
	s.broadcastToParticipants(updated, ws.Event{
		Op:   ws.OpVoiceMessageUpdate,
		Data: updated,
	})
	return updated, nil
}

func (s *voiceMessageService) Delete(ctx context.Context, userID, channelID, messageID string) error {
	lock := s.roomLock(channelID)
	lock.Lock()
	defer lock.Unlock()
	existing, err := s.repo.GetByID(ctx, messageID)
	if err != nil {
		return err
	}
	if existing.ChannelID != channelID {
		return pkg.ErrNotFound
	}
	session, err := s.Session(userID, channelID)
	if err != nil {
		return err
	}
	if existing.SessionStart != session {
		return pkg.ErrNotFound
	}
	if existing.UserID != userID && !s.CanManage(ctx, userID, channelID) {
		return pkg.ErrForbidden
	}

	return s.deleteVoiceMessage(ctx, existing)
}

// DeleteAsModerator is the report-handling path; the admin is not in the voice channel.
func (s *voiceMessageService) DeleteAsModerator(ctx context.Context, messageID string) error {
	existing, err := s.repo.GetByID(ctx, messageID)
	if err != nil {
		return err
	}
	lock := s.roomLock(existing.ChannelID)
	lock.Lock()
	defer lock.Unlock()
	return s.deleteVoiceMessage(ctx, existing)
}

// deleteVoiceMessage is the shared core: files, row, broadcast to current participants.
func (s *voiceMessageService) deleteVoiceMessage(ctx context.Context, existing *models.VoiceMessage) error {
	messageID := existing.ID

	urls, err := s.repo.RemoveWithFiles(ctx, existing.ChannelID, existing.SessionStart, messageID)
	if err != nil {
		return err
	}
	s.removeFiles(urls)
	s.broadcastToParticipants(existing, ws.Event{
		Op: ws.OpVoiceMessageDelete,
		Data: ws.VoiceMessageDeleteData{
			ID:        messageID,
			ChannelID: existing.ChannelID,
		},
	})
	return nil
}

// A failed upload owns no DB rows. Its cleanup must survive client cancellation.
func (s *voiceMessageService) DiscardFiles(attachments []models.VoiceMessageAttachment) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, a := range attachments {
		if err := s.fileDeleter.DeleteFromURLChecked(a.FileURL); err != nil {
			if err := s.repo.QueueFile(ctx, a.FileURL); err != nil {
				log.Printf("[voice-msg] queue staged file removal: %v", err)
			}
		}
	}
}

func (s *voiceMessageService) removeFiles(urls []string) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	for _, url := range urls {
		if err := s.fileDeleter.DeleteFromURLChecked(url); err != nil {
			log.Print("[voice-msg] disk removal deferred to cleanup worker")
			continue
		}
		if err := s.repo.FileRemoved(ctx, url); err != nil {
			log.Printf("[voice-msg] acknowledge removal: %v", err)
		}
	}
}

func (s *voiceMessageService) CleanupChannel(ctx context.Context, channelID string, session int64) {
	lock := s.roomLock(channelID)
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Duration(attempt) * time.Second):
			}
		}
		lock.Lock()
		urls, err := s.repo.RemoveWithFiles(ctx, channelID, session, "")
		lock.Unlock()
		if err == nil {
			s.removeFiles(urls)
			return
		}
		log.Printf("[voice-msg] cleanup channel=%s attempt=%d: %v", channelID, attempt+1, err)
	}
}

func (s *voiceMessageService) CanManage(ctx context.Context, userID, channelID string) bool {
	perms, err := s.permissions.ResolveChannelPermissionsFresh(ctx, userID, channelID)
	return err == nil && perms.Has(models.PermManageMessages)
}

func (s *voiceMessageService) SetReaction(ctx context.Context, userID, channelID, messageID, emoji string, active bool) ([]models.ReactionGroup, error) {
	lock := s.roomLock(channelID)
	lock.Lock()
	defer lock.Unlock()
	session, err := s.Session(userID, channelID)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(emoji) == "" || utf8.RuneCountInString(emoji) > MaxEmojiLength {
		return nil, pkg.ErrBadRequest
	}
	msg, err := s.repo.GetByID(ctx, messageID)
	if err != nil {
		return nil, err
	}
	if msg.ChannelID != channelID || msg.SessionStart != session {
		return nil, pkg.ErrNotFound
	}
	if err := s.repo.SetReaction(ctx, messageID, userID, emoji, active); err != nil {
		return nil, err
	}
	groups, err := s.repo.Reactions(ctx, []string{messageID})
	if err != nil {
		return nil, err
	}
	reactions := groups[messageID]
	if reactions == nil {
		reactions = []models.ReactionGroup{}
	}
	s.broadcastToParticipants(msg, ws.Event{Op: ws.OpVoiceReactionUpdate, Data: map[string]any{
		"channel_id": channelID, "message_id": messageID, "reactions": reactions,
	}})
	return reactions, nil
}

func (s *voiceMessageService) enrich(ctx context.Context, msgs []models.VoiceMessage) error {
	if len(msgs) == 0 {
		return nil
	}
	ids := make([]string, len(msgs))
	for i, m := range msgs {
		ids[i] = m.ID
	}
	atts, err := s.repo.GetAttachmentsByMessageIDs(ctx, ids)
	if err != nil {
		return fmt.Errorf("load voice message attachments: %w", err)
	}
	reactions, err := s.repo.Reactions(ctx, ids)
	if err != nil {
		return fmt.Errorf("load voice reactions: %w", err)
	}
	for i := range msgs {
		msgs[i].Reactions = reactions[msgs[i].ID]
		msgs[i].Attachments = s.signAttachments(atts[msgs[i].ID])
	}
	return nil
}

func (s *voiceMessageService) signAttachments(atts []models.VoiceMessageAttachment) []models.VoiceMessageAttachment {
	if len(atts) == 0 {
		return nil
	}
	out := make([]models.VoiceMessageAttachment, len(atts))
	for i, a := range atts {
		a.FileURL = s.urlSigner.SignURL(a.FileURL)
		out[i] = a
	}
	return out
}

// broadcastToParticipants sends an event only to users currently in the voice channel,
// matching the ephemeral-by-presence semantic — people not in voice don't get noise.
func (s *voiceMessageService) broadcastToParticipants(msg *models.VoiceMessage, event ws.Event) {
	session, users := s.voiceMembership.VoiceChatSession(msg.ChannelID)
	if session == msg.SessionStart && len(users) > 0 {
		s.hub.BroadcastToUsers(users, event)
	}
}
