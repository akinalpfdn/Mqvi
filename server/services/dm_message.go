// Package services — DM message CRUD.
// Sending, with its privacy rules, lives in dm_send.go.
package services

import (
	"context"
	"fmt"
	"log"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/ws"
)

// SetPushNotifier wires the (optional) push notifier. No-op safe: pushToRecipient
// guards on nil, so push stays disabled when never set.
func (s *dmService) SetPushNotifier(n PushNotifier) {
	s.pushNotifier = n
}

func (s *dmService) GetMessages(ctx context.Context, userID, channelID string, beforeID string, limit int) (*models.DMMessagePage, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}

	channel, err := s.verifyChannelMembership(ctx, userID, channelID)
	if err != nil {
		return nil, err
	}

	// Read before the page: a change landing between the two is then asked for again, never skipped.
	head, err := s.dmRepo.MessageChangeLogHead(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to read the DM change position: %w", err)
	}

	messages, err := s.dmRepo.GetMessages(ctx, channelID, beforeID, limit+1)
	if err != nil {
		return nil, fmt.Errorf("failed to get DM messages: %w", err)
	}

	// Nothing older than a message that is gone is not the start of the conversation.
	cursorMissing := false
	if beforeID != "" && len(messages) == 0 {
		found, err := s.dmRepo.MessageInChannel(ctx, beforeID, channelID)
		if err != nil {
			return nil, err
		}
		cursorMissing = !found
	}

	hasMore := len(messages) > limit
	if hasMore {
		messages = messages[:limit]
	}

	// Reverse: DB returns DESC, frontend expects ASC
	for i, j := 0, len(messages)-1; i < j; i, j = i+1, j-1 {
		messages[i], messages[j] = messages[j], messages[i]
	}

	if err := s.enrichMessages(ctx, messages); err != nil {
		return nil, err
	}

	if messages == nil {
		messages = []models.DMMessage{}
	}

	if err := s.markOwnTicks(ctx, channel, userID, messages); err != nil {
		return nil, err
	}

	return &models.DMMessagePage{
		Messages:      messages,
		HasMore:       hasMore,
		CursorMissing: cursorMissing,
		ChangesSeq:    head,
	}, nil
}

func (s *dmService) GetMessageChanges(ctx context.Context, userID, channelID string, after int64, limit int, creates bool) (*models.DMMessageChanges, error) {
	channel, err := s.verifyChannelMembership(ctx, userID, channelID)
	if err != nil {
		return nil, err
	}
	if limit <= 0 || limit > maxChangeRows {
		limit = maxChangeRows
	}
	changes, err := s.dmRepo.MessageChanges(ctx, channelID, after, limit, creates)
	if err != nil {
		return nil, fmt.Errorf("failed to read the DM's changes: %w", err)
	}
	changed := [][]models.DMMessage{changes.Edited}
	if changes.Created != nil {
		changed = append(changed, *changes.Created)
	}
	for _, messages := range changed {
		if err := s.enrichMessages(ctx, messages); err != nil {
			return nil, err
		}
		if err := s.markOwnTicks(ctx, channel, userID, messages); err != nil {
			return nil, err
		}
	}
	return changes, nil
}

// markOwnTicks sets Delivered and Read on the requester's own messages: whether the other participant has received and
// read each one, so a reload shows the same ticks the live events built.
func (s *dmService) markOwnTicks(ctx context.Context, channel *models.DMChannel, userID string, messages []models.DMMessage) error {
	peerID := otherParticipant(channel, userID)
	var own []string
	for _, m := range messages {
		if m.UserID == userID {
			own = append(own, m.ID)
		}
	}
	if len(own) == 0 || peerID == userID {
		return nil
	}
	delivered, err := s.dmRepo.DeliveredMessageIDs(ctx, peerID, channel.ID, own)
	if err != nil {
		return err
	}
	read, err := s.dmRepo.ReadMessageIDs(ctx, peerID, channel.ID, own)
	if err != nil {
		return err
	}
	for i := range messages {
		if messages[i].UserID == userID {
			d, seen := delivered[messages[i].ID], read[messages[i].ID]
			messages[i].Delivered, messages[i].Read = &d, &seen
		}
	}
	return nil
}

// CreateCallLog writes a plaintext system message recording a finished P2P call
// into the DM channel between the two users and broadcasts it to both. Plaintext
// (encryption_version=0) — it carries call metadata, not private content. Bypasses
// the DM-request/privacy gate of SendMessage: the parties are friends (P2P calls
// require it) and this is server-generated.
func (s *dmService) CreateCallLog(ctx context.Context, callerID, receiverID string, meta models.CallMeta) error {
	channel, err := s.GetOrCreateChannel(ctx, callerID, receiverID)
	if err != nil {
		return fmt.Errorf("call log: get/create channel: %w", err)
	}

	author, err := s.userRepo.GetByID(ctx, meta.CallerID)
	if err != nil {
		return fmt.Errorf("call log: get caller: %w", err)
	}
	author.PasswordHash = ""

	msg := &models.DMMessage{
		DMChannelID: channel.ID,
		UserID:      meta.CallerID,
		MessageType: models.MessageTypeCall,
		CallMeta:    &meta,
		Author:      author,
	}
	if err := s.dmRepo.CreateMessage(ctx, msg); err != nil {
		return fmt.Errorf("call log: create message: %w", err)
	}

	// Resurface a hidden DM on a missed/finished call.
	s.unhide(channel.ID, callerID, receiverID)
	s.signMessage(msg)
	event := ws.Event{Op: ws.OpDMMessageCreate, Data: msg}
	s.hub.BroadcastToUser(callerID, event)
	s.hub.BroadcastToUser(receiverID, event)
	return nil
}

func (s *dmService) EditMessage(ctx context.Context, userID, messageID string, req *models.UpdateDMMessageRequest) (*models.DMMessage, error) {
	if err := req.Validate(); err != nil {
		return nil, fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error())
	}

	msg, channel, err := s.verifyMessageAccess(ctx, userID, messageID)
	if err != nil {
		return nil, err
	}

	if msg.UserID != userID {
		return nil, fmt.Errorf("%w: you can only edit your own messages", pkg.ErrForbidden)
	}
	if msg.Sticker != nil {
		return nil, errStickerEdit()
	}

	if err := s.rejectIfBlockedInChannel(ctx, userID, channel); err != nil {
		return nil, err
	}

	// An edit writes `content` without touching encryption_version or ciphertext, so a plaintext
	// edit of an encrypted message leaves readable text beside the ciphertext the UI still shows.
	if err := enforceDMEncryptionPolicy(channel, req.EncryptionVersion); err != nil {
		return nil, err
	}

	updated, err := s.dmRepo.UpdateMessage(ctx, messageID, req)
	if err != nil {
		return nil, err
	}

	s.signMessage(updated)
	s.broadcastToBothUsers(channel, ws.Event{
		Op:   ws.OpDMMessageUpdate,
		Data: updated,
	})

	return updated, nil
}

func (s *dmService) DeleteMessage(ctx context.Context, userID, messageID string) error {
	msg, channel, err := s.verifyMessageAccess(ctx, userID, messageID)
	if err != nil {
		return err
	}

	if msg.UserID != userID {
		return fmt.Errorf("%w: you can only delete your own messages", pkg.ErrForbidden)
	}

	return s.deleteDMMessage(ctx, msg, channel)
}

// DeleteMessageAsModerator is the report-handling path; no membership check.
func (s *dmService) DeleteMessageAsModerator(ctx context.Context, messageID string) error {
	msg, err := s.dmRepo.GetMessageByID(ctx, messageID)
	if err != nil {
		return err
	}
	channel, err := s.dmRepo.GetChannelByID(ctx, msg.DMChannelID)
	if err != nil {
		return err
	}
	return s.deleteDMMessage(ctx, msg, channel)
}

// deleteDMMessage is the shared core: row, announcement to both participants, files, quota. The files go last: a delete
// that fails must not leave a message without them.
func (s *dmService) deleteDMMessage(ctx context.Context, msg *models.DMMessage, channel *models.DMChannel) error {
	// Read before the delete: the attachment rows go with the message.
	attachments, err := s.dmRepo.GetAttachmentsByMessageIDs(ctx, []string{msg.ID})
	if err != nil {
		return fmt.Errorf("failed to get DM attachments: %w", err)
	}
	position, err := s.dmRepo.DeleteMessage(ctx, msg.ID)
	if err != nil {
		return err
	}
	s.broadcastToBothUsers(channel, ws.Event{
		Op: ws.OpDMMessageDelete,
		Data: withPosition(map[string]any{
			"id":            msg.ID,
			"dm_channel_id": msg.DMChannelID,
		}, position),
	})

	var released int64
	for _, a := range attachments[msg.ID] {
		deleteStoredFile(s.fileDeleter, a.FileURL, a.ThumbURL)
		released += models.StoredBytes(a.FileSize, a.ThumbSize)
	}
	if released > 0 {
		if err := s.storageService.Release(context.WithoutCancel(ctx), msg.UserID, released); err != nil {
			log.Printf("[dm] failed to release storage quota for user %s: %v", msg.UserID, err)
		}
	}
	return nil
}
