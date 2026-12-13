// Package services — ephemeral voice channel chat.
// Access is gated to users currently in the target voice channel. The entire
// chat (DB rows + on-disk attachment files) is wiped via CleanupChannel when
// the last participant leaves (called from voiceService.stopChannelTimerLocked).
package services

import (
	"context"
	"fmt"
	"log"
	"slices"
	"strings"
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
	// AttachFile records an uploaded file against an existing voice message.
	// Used by the handler after the upload pipeline stores the file on disk.
	AttachFile(ctx context.Context, messageID, filename, fileURL string, fileSize int64, mimeType *string) (*models.VoiceMessageAttachment, error)
	// BroadcastCreate publishes a fully-enriched create event after attachments are attached.
	BroadcastCreate(ctx context.Context, message *models.VoiceMessage)
	// CleanupChannel wipes every message + attachment file for a channel. Called on N→0.
	CleanupChannel(ctx context.Context, channelID string, session int64)
}

type voiceMessageService struct {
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
		repo:            repo,
		permissions:     permissions,
		voiceMembership: voiceMembership,
		hub:             hub,
		urlSigner:       urlSigner,
		fileDeleter:     fileDeleter,
	}
}

func (s *voiceMessageService) requireMember(userID, channelID string) (int64, error) {
	session, users := s.voiceMembership.VoiceChatSession(channelID)
	if session == 0 || !slices.Contains(users, userID) {
		return 0, fmt.Errorf("%w: not currently in voice channel", pkg.ErrForbidden)
	}
	return session, nil
}

func (s *voiceMessageService) Create(ctx context.Context, userID, channelID string, req *models.CreateVoiceMessageRequest) (*models.VoiceMessage, error) {
	if err := req.Validate(); err != nil {
		return nil, fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error())
	}
	session, err := s.requireMember(userID, channelID)
	if err != nil {
		return nil, err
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
	if err := s.repo.Create(ctx, msg); err != nil {
		return nil, err
	}

	// Re-fetch with author JOIN for the response payload.
	full, err := s.repo.GetByID(ctx, msg.ID)
	if err != nil {
		return nil, fmt.Errorf("reload voice message: %w", err)
	}
	return full, nil
}

func (s *voiceMessageService) List(ctx context.Context, userID, channelID string, before int64, limit int) ([]models.VoiceMessage, error) {
	session, err := s.requireMember(userID, channelID)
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
	session, err := s.requireMember(userID, channelID)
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
	existing, err := s.repo.GetByID(ctx, messageID)
	if err != nil {
		return err
	}
	if existing.ChannelID != channelID {
		return pkg.ErrNotFound
	}
	session, err := s.requireMember(userID, channelID)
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
	return s.deleteVoiceMessage(ctx, existing)
}

// deleteVoiceMessage is the shared core: files, row, broadcast to current participants.
func (s *voiceMessageService) deleteVoiceMessage(ctx context.Context, existing *models.VoiceMessage) error {
	messageID := existing.ID

	// Grab attachment URLs before delete so we can purge files after the cascade.
	atts, _ := s.repo.GetAttachmentsByMessageIDs(ctx, []string{messageID})
	if err := s.repo.Delete(ctx, messageID); err != nil {
		return err
	}
	for _, a := range atts[messageID] {
		s.fileDeleter.DeleteFromURL(a.FileURL)
	}

	s.broadcastToParticipants(existing, ws.Event{
		Op: ws.OpVoiceMessageDelete,
		Data: ws.VoiceMessageDeleteData{
			ID:        messageID,
			ChannelID: existing.ChannelID,
		},
	})
	return nil
}

func (s *voiceMessageService) AttachFile(ctx context.Context, messageID, filename, fileURL string, fileSize int64, mimeType *string) (*models.VoiceMessageAttachment, error) {
	att := &models.VoiceMessageAttachment{
		VoiceMessageID: messageID,
		Filename:       filename,
		FileURL:        fileURL,
		FileSize:       fileSize,
		MimeType:       mimeType,
	}
	if err := s.repo.CreateAttachment(ctx, att); err != nil {
		return nil, err
	}
	return att, nil
}

func (s *voiceMessageService) BroadcastCreate(ctx context.Context, message *models.VoiceMessage) {
	// Sign attachment URLs at egress.
	atts, _ := s.repo.GetAttachmentsByMessageIDs(ctx, []string{message.ID})
	message.Attachments = s.signAttachments(atts[message.ID])

	s.broadcastToParticipants(message, ws.Event{
		Op:   ws.OpVoiceMessageCreate,
		Data: message,
	})
}

func (s *voiceMessageService) CleanupChannel(ctx context.Context, channelID string, session int64) {
	urls, err := s.repo.AttachmentURLs(ctx, channelID, session)
	if err != nil {
		log.Printf("[voice-msg] cleanup file list failed channel=%s: %v", channelID, err)
	}
	if err := s.repo.DeleteByChannel(ctx, channelID, session); err != nil {
		log.Printf("[voice-msg] cleanup delete failed channel=%s: %v", channelID, err)
		return
	}
	for _, url := range urls {
		s.fileDeleter.DeleteFromURL(url)
	}
}

func (s *voiceMessageService) CanManage(ctx context.Context, userID, channelID string) bool {
	perms, err := s.permissions.ResolveChannelPermissionsFresh(ctx, userID, channelID)
	return err == nil && perms.Has(models.PermManageMessages)
}

func (s *voiceMessageService) SetReaction(ctx context.Context, userID, channelID, messageID, emoji string, active bool) ([]models.ReactionGroup, error) {
	session, err := s.requireMember(userID, channelID)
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
