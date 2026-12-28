// Package services — sending a DM: who may write to whom, storing the message with its files, announcing it.
package services

import (
	"context"
	"errors"
	"fmt"
	"log"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
)

// enforceDMEncryptionPolicy makes the message's encryption match the conversation's setting, in both
// directions. The client alone picks the path, so a client that misreads the state would store the
// message in the clear — or, the other way, as ciphertext nobody in the conversation can decrypt.
func enforceDMEncryptionPolicy(channel *models.DMChannel, encryptionVersion int) error {
	if channel.E2EEEnabled && encryptionVersion != 1 {
		return pkg.WithCode(
			fmt.Errorf("%w: this conversation requires end-to-end encrypted messages", pkg.ErrBadRequest),
			pkg.CodeEncryptionRequired,
		)
	}
	if !channel.E2EEEnabled && encryptionVersion == 1 {
		return pkg.WithCode(
			fmt.Errorf("%w: this conversation does not use end-to-end encryption", pkg.ErrBadRequest),
			pkg.CodeEncryptionNotAvailable,
		)
	}
	return nil
}

func (s *dmService) SendMessage(ctx context.Context, userID, channelID string, req *models.CreateDMMessageRequest, storeFiles StoreFiles[models.DMAttachment]) (*models.DMMessage, bool, error) {
	if err := req.Validate(); err != nil {
		return nil, false, fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error())
	}

	channel, err := s.verifyChannelMembership(ctx, userID, channelID)
	if err != nil {
		return nil, false, err
	}

	// A retry of a send that went through. Answered before the request/privacy rules, which the
	// first send can change: a first message turns the conversation into a pending request, and
	// "pending, initiator already sent" would refuse the retry of that very message.
	if req.ClientNonce != "" {
		if stored, err := s.storedByNonce(ctx, channelID, userID, req.ClientNonce); err != nil || stored != nil {
			return stored, stored != nil, err
		}
	}

	msg, err := s.sendMessage(ctx, userID, channel, req, storeFiles)
	// Two copies of one send raced past the lookup; the index let one in. This is the other.
	if errors.Is(err, repository.ErrDuplicateClientNonce) {
		stored, lookupErr := s.storedByNonce(ctx, channelID, userID, req.ClientNonce)
		if lookupErr != nil {
			return nil, false, fmt.Errorf("failed to load the DM stored under this client nonce: %w", lookupErr)
		}
		if stored == nil {
			return nil, false, errors.New("the DM stored under this client nonce is gone")
		}
		return stored, true, nil
	}
	return msg, false, err
}

// storedByNonce returns the author's DM already stored under this nonce, or nil when there is none.
// Reused for another conversation it is a client bug, refused rather than answered.
func (s *dmService) storedByNonce(ctx context.Context, channelID, userID, nonce string) (*models.DMMessage, error) {
	id, storedChannel, err := s.dmRepo.GetMessageByAuthorNonce(ctx, userID, nonce)
	if errors.Is(err, pkg.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if storedChannel != channelID {
		return nil, fmt.Errorf("%w: client_nonce was already used for another conversation", pkg.ErrConflict)
	}
	stored, err := s.dmRepo.GetMessageByID(ctx, id)
	if err != nil {
		return nil, fmt.Errorf("failed to load stored DM: %w", err)
	}
	messages := []models.DMMessage{*stored}
	if err := s.enrichMessages(ctx, messages); err != nil {
		return nil, err
	}
	messages[0].ClientNonce = &nonce
	// Without it the sender could not tell an old message from a new one.
	if messages[0].ChangePosition, err = s.dmRepo.MessageCreatePosition(ctx, channelID, id); err != nil {
		return nil, err
	}
	return &messages[0], nil
}

// sendMessage stores and announces a new DM. Everything the announcement needs is read before the commit: once stored, a
// message is always announced, whatever happens to the request that sent it.
func (s *dmService) sendMessage(ctx context.Context, userID string, channel *models.DMChannel, req *models.CreateDMMessageRequest, storeFiles StoreFiles[models.DMAttachment]) (*models.DMMessage, error) {
	author, err := s.userRepo.GetByID(ctx, userID)
	if err != nil {
		return nil, fmt.Errorf("failed to look up sender: %w", err)
	}
	author.PasswordHash = ""

	startsRequest, err := s.authorizeSend(ctx, author, channel, req.EncryptionVersion)
	if err != nil {
		return nil, err
	}
	msg, err := s.newMessage(ctx, author, channel.ID, req)
	if err != nil {
		return nil, err
	}
	if storeFiles != nil {
		if msg.ID, err = newMessageID(); err != nil {
			return nil, err
		}
		msg.Attachments, err = storeFiles(ctx, msg.ID)
		if err == nil {
			// Scanning files takes time: a block or a request may stand in the way by now.
			startsRequest, err = s.reauthorizeSend(ctx, author, channel.ID, req.EncryptionVersion)
		}
	}
	if err == nil {
		err = s.storeMessage(ctx, msg, startsRequest)
	}
	if err != nil {
		for _, a := range msg.Attachments {
			deleteStoredFile(s.fileDeleter, a.FileURL, a.ThumbURL)
		}
		return nil, err
	}

	s.signMessage(msg)
	s.announceCreated(channel, msg, startsRequest)
	return msg, nil
}

// newMessage builds the message a request asks for, with its author and the message it answers.
func (s *dmService) newMessage(ctx context.Context, author *models.User, channelID string, req *models.CreateDMMessageRequest) (*models.DMMessage, error) {
	msg := &models.DMMessage{
		DMChannelID:       channelID,
		UserID:            author.ID,
		Author:            author,
		EncryptionVersion: req.EncryptionVersion,
		Ciphertext:        req.Ciphertext,
		SenderDeviceID:    req.SenderDeviceID,
		E2EEMetadata:      req.E2EEMetadata,
	}
	if req.Content != "" {
		msg.Content = &req.Content
	}
	if req.ClientNonce != "" {
		msg.ClientNonce = &req.ClientNonce
	}
	if req.StickerID != "" {
		msg.Sticker = &models.MessageSticker{ID: req.StickerID}
	}
	if req.ReplyToID == nil || *req.ReplyToID == "" {
		return msg, nil
	}

	refMsg, err := s.dmRepo.GetMessageByID(ctx, *req.ReplyToID)
	if errors.Is(err, pkg.ErrNotFound) {
		return nil, fmt.Errorf("%w: referenced message not found", pkg.ErrBadRequest)
	}
	if err != nil {
		return nil, fmt.Errorf("failed to read the referenced DM: %w", err)
	}
	if refMsg.DMChannelID != channelID {
		return nil, fmt.Errorf("%w: referenced message is not in this DM channel", pkg.ErrBadRequest)
	}
	msg.ReplyToID = req.ReplyToID
	msg.ReferencedMessage = &models.MessageReference{ID: refMsg.ID, Content: refMsg.Content, Author: refMsg.Author, Sticker: refMsg.Sticker != nil}
	return msg, nil
}

// reauthorizeSend is authorizeSend on the conversation as it is now.
func (s *dmService) reauthorizeSend(ctx context.Context, sender *models.User, channelID string, encryptionVersion int) (bool, error) {
	channel, err := s.dmRepo.GetChannelByID(ctx, channelID)
	if err != nil {
		return false, err
	}
	return s.authorizeSend(ctx, sender, channel, encryptionVersion)
}

// authorizeSend checks that the sender may write this in the conversation now, and reports whether the message starts a
// DM request.
func (s *dmService) authorizeSend(ctx context.Context, sender *models.User, channel *models.DMChannel, encryptionVersion int) (startsRequest bool, err error) {
	if err := enforceDMEncryptionPolicy(channel, encryptionVersion); err != nil {
		return false, err
	}

	recipientID := otherParticipant(channel, sender.ID)
	// Reject sending to a deleted/tombstone recipient — DM channel may still exist
	// but the other party is gone.
	recipient, err := s.userRepo.GetActiveByID(ctx, recipientID)
	if errors.Is(err, pkg.ErrNotFound) {
		return false, fmt.Errorf("%w: recipient is no longer available", pkg.ErrNotFound)
	}
	if err != nil {
		return false, fmt.Errorf("failed to look up recipient: %w", err)
	}

	if err := s.rejectIfBlocked(ctx, sender.IsPlatformAdmin, sender.ID, recipientID); err != nil {
		return false, err
	}
	if sender.IsPlatformAdmin {
		return false, nil
	}
	return s.requestGate(ctx, sender.ID, recipient, channel)
}

// requestGate applies the recipient's DM privacy and the request flow; it reports whether this message starts a request.
func (s *dmService) requestGate(ctx context.Context, userID string, recipient *models.User, channel *models.DMChannel) (bool, error) {
	if channel.Status == models.DMStatusPending && channel.InitiatedBy != nil {
		return false, pendingRefusal(userID, channel)
	}
	// Only a never-requested channel (InitiatedBy==nil) starts the request flow.
	// Once a request was accepted InitiatedBy stays set, so messages flow freely
	// even before the recipient replies — otherwise the initiator gets stuck on 403.
	if channel.Status != models.DMStatusAccepted || channel.InitiatedBy != nil || s.friendChecker == nil {
		return false, nil
	}
	if recipient.DMPrivacy != "message_request" && recipient.DMPrivacy != "friends_only" {
		return false, nil
	}

	friends, err := s.friendChecker.AreFriends(ctx, userID, recipient.ID)
	if err != nil {
		return false, fmt.Errorf("failed to check friendship: %w", err)
	}
	if friends {
		return false, nil
	}
	if recipient.DMPrivacy == "friends_only" {
		return false, fmt.Errorf("%w: this user only accepts messages from friends", pkg.ErrForbidden)
	}

	// The other party has written here: the conversation is established, no request is needed.
	theirs, err := s.dmRepo.CountMessagesBySender(ctx, channel.ID, recipient.ID)
	if err != nil {
		return false, fmt.Errorf("failed to count messages: %w", err)
	}
	if theirs > 0 {
		return false, nil
	}
	mine, err := s.dmRepo.CountMessagesBySender(ctx, channel.ID, userID)
	if err != nil {
		return false, fmt.Errorf("failed to count messages: %w", err)
	}
	if mine > 0 {
		return false, errRequestPending()
	}
	return true, nil
}

// storeMessage writes the message; one that starts a request turns the conversation pending in the same transaction, so
// neither exists without the other.
func (s *dmService) storeMessage(ctx context.Context, msg *models.DMMessage, startsRequest bool) error {
	if !startsRequest {
		return s.dmRepo.CreateMessage(ctx, msg)
	}
	err := s.dmRepo.CreateRequestMessage(ctx, msg)
	if !errors.Is(err, repository.ErrRequestStarted) {
		return err
	}
	// The request may have been started by a copy of this very send: then it is a repeat.
	if msg.ClientNonce != nil {
		_, _, lookupErr := s.dmRepo.GetMessageByAuthorNonce(ctx, msg.UserID, *msg.ClientNonce)
		if lookupErr == nil {
			return repository.ErrDuplicateClientNonce
		}
		if !errors.Is(lookupErr, pkg.ErrNotFound) {
			return fmt.Errorf("failed to look up the DM stored under this client nonce: %w", lookupErr)
		}
	}
	// Another first message turned the conversation pending meanwhile: refuse as that request decides.
	channel, err := s.dmRepo.GetChannelByID(ctx, msg.DMChannelID)
	if err != nil {
		return fmt.Errorf("failed to read the DM after a raced request: %w", err)
	}
	return pendingRefusal(msg.UserID, channel)
}

// pendingRefusal refuses a send in a pending conversation: its initiator waits for the answer, the recipient answers
// first.
func pendingRefusal(userID string, channel *models.DMChannel) error {
	if channel.InitiatedBy != nil && *channel.InitiatedBy == userID {
		return errRequestPending()
	}
	return fmt.Errorf("%w: dm_request_not_accepted", pkg.ErrForbidden)
}

func errRequestPending() error {
	return fmt.Errorf("%w: dm_request_pending", pkg.ErrForbidden)
}

// announceCreated tells both participants of a stored message. It takes no context on purpose: the message is committed,
// and a sender who hung up must not keep it from the recipient.
func (s *dmService) announceCreated(channel *models.DMChannel, msg *models.DMMessage, startsRequest bool) {
	recipientID := otherParticipant(channel, msg.UserID)
	s.unhide(channel.ID, recipientID, msg.UserID)
	s.broadcastToBothUsers(channel, ws.Event{Op: ws.OpDMMessageCreate, Data: msg})
	s.pushToRecipient(recipientID, msg)

	if startsRequest {
		s.broadcastToBothUsers(channel, ws.Event{
			Op: ws.OpDMChannelStatusChange,
			Data: map[string]any{
				"dm_channel_id": channel.ID,
				"status":        models.DMStatusPending,
				"initiated_by":  msg.UserID,
			},
		})
	}
}

// unhide shows the conversation again to users who hid it, best-effort.
func (s *dmService) unhide(channelID string, userIDs ...string) {
	if s.unhider == nil {
		return
	}
	for _, userID := range userIDs {
		if err := s.unhider.UnhideForNewMessage(context.Background(), userID, channelID); err != nil {
			log.Printf("[dm] failed to unhide %s for %s: %v", channelID, userID, err)
		}
	}
}

// pushToRecipient pushes the message to the recipient's phone, off the response path, unless they muted the conversation.
// A failed mute check still pushes: a transient DB error must not silently swallow notifications.
func (s *dmService) pushToRecipient(recipientID string, msg *models.DMMessage) {
	if s.pushNotifier == nil {
		return
	}
	sender, content := pushDisplayName(msg.Author), ""
	if msg.Content != nil {
		content = *msg.Content
	}
	encrypted, channelID, senderID, messageID := msg.EncryptionVersion == 1, msg.DMChannelID, msg.UserID, msg.ID
	// Ends after one lookup and one hand-off to the notifier.
	go func() {
		muted, err := s.dmRepo.IsChannelMuted(context.Background(), recipientID, channelID)
		if err != nil {
			log.Printf("[dm] push mute check failed for %s/%s: %v", recipientID, channelID, err)
		}
		if muted {
			return
		}
		s.pushNotifier.NotifyDM(recipientID, sender, content, encrypted, channelID, senderID, messageID)
	}()
}

// otherParticipant is the conversation's other member.
func otherParticipant(channel *models.DMChannel, userID string) string {
	if channel.User1ID == userID {
		return channel.User2ID
	}
	return channel.User1ID
}
