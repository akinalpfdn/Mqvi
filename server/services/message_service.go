package services

import (
	"context"
	"errors"
	"fmt"
	"log"
	"regexp"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
)

// Discord-style: <@userId> user, <@&roleId> role. [a-z0-9] covers hex IDs and legacy seeded role IDs.
var userMentionRegex = regexp.MustCompile(`<@([a-z0-9]+)>`)
var roleMentionRegex = regexp.MustCompile(`<@&([a-z0-9]+)>`)

type MessageService interface {
	GetByChannelID(ctx context.Context, channelID string, userID string, beforeID string, limit int) (*models.MessagePage, error)
	// GetChanges returns what changed in the channel after a position, for its readers only. creates adds new messages
	// and pins to the answer; reactions then arrive as edits.
	GetChanges(ctx context.Context, channelID string, userID string, after int64, limit int, creates bool) (*models.MessageChanges, error)
	// Create stores a message with its files (storeFiles, nil without any) and announces it. With a client nonce already
	// used by this author in this channel it returns the stored message and repeat=true instead: nothing is created,
	// counted or announced. When it does not store a new message, the files storeFiles stored are deleted again.
	Create(ctx context.Context, channelID string, userID string, req *models.CreateMessageRequest, storeFiles StoreFiles[models.Attachment]) (msg *models.Message, repeat bool, err error)
	Update(ctx context.Context, serverID string, id string, userID string, req *models.UpdateMessageRequest) (*models.Message, error)
	Delete(ctx context.Context, serverID string, id string, userID string, userPermissions models.Permission) error
	// DeleteAsModerator removes a message for platform moderation; no membership or permission check.
	DeleteAsModerator(ctx context.Context, id string) error
}

type messageService struct {
	messageRepo     repository.MessageRepository
	attachmentRepo  repository.AttachmentRepository
	channelRepo     repository.ChannelRepository
	userRepo        repository.UserRepository
	mentionRepo     repository.MentionRepository
	roleMentionRepo repository.RoleMentionRepository
	roleRepo        repository.RoleRepository
	reactionRepo    repository.ReactionRepository
	hub             ws.BroadcastAndOnline
	permResolver    ChannelPermAudienceResolver
	urlSigner       FileURLSigner
	fileDeleter     FileDeleter
	storageService  StorageService
	serverReader    ServerEncryptionReader
}

// ServerEncryptionReader reports a server's encryption policy. Narrow on purpose: the message path
// needs one flag, not the whole server row, and it asks on every send.
type ServerEncryptionReader interface {
	IsE2EEEnabled(ctx context.Context, serverID string) (bool, error)
}

func NewMessageService(
	messageRepo repository.MessageRepository,
	attachmentRepo repository.AttachmentRepository,
	channelRepo repository.ChannelRepository,
	userRepo repository.UserRepository,
	mentionRepo repository.MentionRepository,
	roleMentionRepo repository.RoleMentionRepository,
	roleRepo repository.RoleRepository,
	reactionRepo repository.ReactionRepository,
	hub ws.BroadcastAndOnline,
	permResolver ChannelPermAudienceResolver,
	urlSigner FileURLSigner,
	fileDeleter FileDeleter,
	storageService StorageService,
	serverReader ServerEncryptionReader,
) MessageService {
	return &messageService{
		messageRepo:     messageRepo,
		attachmentRepo:  attachmentRepo,
		channelRepo:     channelRepo,
		userRepo:        userRepo,
		mentionRepo:     mentionRepo,
		roleMentionRepo: roleMentionRepo,
		roleRepo:        roleRepo,
		reactionRepo:    reactionRepo,
		hub:             hub,
		permResolver:    permResolver,
		urlSigner:       urlSigner,
		fileDeleter:     fileDeleter,
		storageService:  storageService,
		serverReader:    serverReader,
	}
}

// enforceServerEncryptionPolicy makes the message's encryption match the server's setting, in both
// directions.
//
// The client picks the path on its own, so a client that misreads the server's state would store a
// message in the clear on an encrypted server — or unreadable ciphertext on a plaintext one. The
// server has to be the one that says no.
func (s *messageService) enforceServerEncryptionPolicy(ctx context.Context, serverID string, encryptionVersion int) error {
	serverEncrypted, err := s.serverReader.IsE2EEEnabled(ctx, serverID)
	if err != nil {
		// A missing server maps to 404, and 4xx bodies carry the error text verbatim — wrapping it
		// would show the caller this function's name. Anything else is internal and becomes a 500.
		if errors.Is(err, pkg.ErrNotFound) {
			return err
		}
		return fmt.Errorf("resolve server encryption policy: %w", err)
	}

	if serverEncrypted && encryptionVersion != 1 {
		return pkg.WithCode(
			fmt.Errorf("%w: this server requires end-to-end encrypted messages", pkg.ErrBadRequest),
			pkg.CodeEncryptionRequired,
		)
	}
	// The other direction matters just as much. Nothing validates a ciphertext, so on a plaintext
	// server anyone could post encryption_version=1 with an arbitrary string: unreadable by every
	// member, absent from search, and beyond moderation. Since an edit now converts the row, it
	// would also let someone turn their own quoted message into permanent noise.
	if !serverEncrypted && encryptionVersion == 1 {
		return pkg.WithCode(
			fmt.Errorf("%w: this server does not use end-to-end encryption", pkg.ErrBadRequest),
			pkg.CodeEncryptionNotAvailable,
		)
	}
	return nil
}

// GetByChannelID returns messages with cursor-based pagination.
// Needs ViewChannel and ReadMessages in the channel (override-aware): hiding a channel denies the first alone.
func (s *messageService) GetByChannelID(ctx context.Context, channelID string, userID string, beforeID string, limit int) (*models.MessagePage, error) {
	channelPerms, err := s.permResolver.ResolveChannelPermissions(ctx, userID, channelID)
	if err != nil {
		return nil, fmt.Errorf("failed to resolve channel permissions: %w", err)
	}
	if !hasAllPermissions(channelPerms, models.PermViewChannel|models.PermReadMessages) {
		return nil, fmt.Errorf("%w: missing view channel or read messages permission for this channel", pkg.ErrForbidden)
	}

	if limit <= 0 || limit > 100 {
		limit = 50
	}

	// Read before the page: a change landing between the two is then asked for again, never skipped.
	head, err := s.messageRepo.ChangeLogHead(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to read the channel's change position: %w", err)
	}

	// Fetch limit+1 to determine if more pages exist
	messages, err := s.messageRepo.GetByChannelID(ctx, channelID, beforeID, limit+1)
	if err != nil {
		return nil, fmt.Errorf("failed to get messages: %w", err)
	}

	// Nothing older than a message that is gone is not the start of the channel.
	cursorMissing := false
	if beforeID != "" && len(messages) == 0 {
		found, err := s.messageRepo.InChannel(ctx, beforeID, channelID)
		if err != nil {
			return nil, err
		}
		cursorMissing = !found
	}

	hasMore := len(messages) > limit
	if hasMore {
		messages = messages[:limit]
	}

	// Reverse: DB returns DESC, frontend expects ASC (oldest first)
	for i, j := 0, len(messages)-1; i < j; i, j = i+1, j-1 {
		messages[i], messages[j] = messages[j], messages[i]
	}

	if err := s.enrichMessages(ctx, messages); err != nil {
		return nil, err
	}

	// nil slice serializes as JSON null — ensure empty array
	if messages == nil {
		messages = []models.Message{}
	}

	return &models.MessagePage{
		Messages:      messages,
		HasMore:       hasMore,
		CursorMissing: cursorMissing,
		ChangesSeq:    head,
	}, nil
}

// maxChangeRows caps one answer of the change feed.
const maxChangeRows = 200

func (s *messageService) GetChanges(ctx context.Context, channelID string, userID string, after int64, limit int, creates bool) (*models.MessageChanges, error) {
	channelPerms, err := s.permResolver.ResolveChannelPermissions(ctx, userID, channelID)
	if err != nil {
		return nil, fmt.Errorf("failed to resolve channel permissions: %w", err)
	}
	// Exactly the audience of the live events (readersOf).
	if !hasAllPermissions(channelPerms, models.PermViewChannel|models.PermReadMessages) {
		return nil, fmt.Errorf("%w: missing view channel or read messages permission for this channel", pkg.ErrForbidden)
	}
	if limit <= 0 || limit > maxChangeRows {
		limit = maxChangeRows
	}
	changes, err := s.messageRepo.Changes(ctx, channelID, after, limit, creates)
	if err != nil {
		return nil, fmt.Errorf("failed to read the channel's changes: %w", err)
	}
	if err := s.enrichMessages(ctx, changes.Edited); err != nil {
		return nil, err
	}
	if changes.Created != nil {
		if err := s.enrichMessages(ctx, *changes.Created); err != nil {
			return nil, err
		}
	}
	return changes, nil
}

func (s *messageService) Create(ctx context.Context, channelID string, userID string, req *models.CreateMessageRequest, storeFiles StoreFiles[models.Attachment]) (*models.Message, bool, error) {
	if err := req.Validate(); err != nil {
		return nil, false, fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error())
	}

	channel, err := s.channelRepo.GetByID(ctx, channelID)
	if err != nil {
		return nil, false, err
	}
	if channel == nil {
		return nil, false, fmt.Errorf("%w: channel not found", pkg.ErrNotFound)
	}

	// A retry of a send that already went through: answer with the stored message before any other check,
	// so one that has changed since (a permission removed, say) cannot turn a
	// message the user did send into an error, and nothing is counted twice.
	if req.ClientNonce != "" {
		if stored, err := s.storedByNonce(ctx, channel, userID, req.ClientNonce); err != nil || stored != nil {
			return stored, stored != nil, err
		}
	}

	msg, err := s.create(ctx, channel, userID, req, storeFiles)
	// Two copies of one send raced past the lookup; the index let one in. This is the other.
	if errors.Is(err, repository.ErrDuplicateClientNonce) {
		stored, lookupErr := s.storedByNonce(ctx, channel, userID, req.ClientNonce)
		if lookupErr != nil {
			return nil, false, fmt.Errorf("failed to load the message stored under this client nonce: %w", lookupErr)
		}
		if stored == nil {
			return nil, false, errors.New("the message stored under this client nonce is gone")
		}
		return stored, true, nil
	}
	return msg, false, err
}

// storedByNonce returns the author's message already stored under this nonce, or nil when there is
// none. The nonce is per author, not per channel: reused for another channel it is a client bug,
// refused rather than answered with a message from somewhere else.
func (s *messageService) storedByNonce(ctx context.Context, channel *models.Channel, userID, nonce string) (*models.Message, error) {
	id, storedChannel, err := s.messageRepo.GetByAuthorNonce(ctx, userID, nonce)
	if errors.Is(err, pkg.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if storedChannel != channel.ID {
		return nil, fmt.Errorf("%w: client_nonce was already used for another channel", pkg.ErrConflict)
	}
	stored, err := s.messageRepo.GetByID(ctx, id)
	if err != nil {
		return nil, fmt.Errorf("failed to load stored message: %w", err)
	}
	messages := []models.Message{*stored}
	if err := s.enrichMessages(ctx, messages); err != nil {
		return nil, err
	}
	messages[0].ClientNonce = &nonce
	messages[0].ServerID = channel.ServerID
	// Without it the sender could not tell an old message from a new one.
	if messages[0].ChangePosition, err = s.messageRepo.CreatePosition(ctx, channel.ID, id); err != nil {
		return nil, err
	}
	return &messages[0], nil
}

// authorizeSend checks that the user may send this to the channel now.
func (s *messageService) authorizeSend(ctx context.Context, channel *models.Channel, userID string, encryptionVersion int) error {
	channelPerms, err := s.permResolver.ResolveChannelPermissions(ctx, userID, channel.ID)
	if err != nil {
		return fmt.Errorf("failed to resolve channel permissions: %w", err)
	}
	if !hasAllPermissions(channelPerms, models.PermViewChannel|models.PermSendMessages) {
		return fmt.Errorf("%w: missing view channel or send messages permission for this channel", pkg.ErrForbidden)
	}
	return s.enforceServerEncryptionPolicy(ctx, channel.ServerID, encryptionVersion)
}

// create stores and announces a new message. Everything the announcement needs is read before the commit: once stored,
// a message is always announced, whatever happens to the request that sent it.
func (s *messageService) create(ctx context.Context, channel *models.Channel, userID string, req *models.CreateMessageRequest, storeFiles StoreFiles[models.Attachment]) (*models.Message, error) {
	if err := s.authorizeSend(ctx, channel, userID, req.EncryptionVersion); err != nil {
		return nil, err
	}
	message, err := s.newMessage(ctx, channel, userID, req)
	if err != nil {
		return nil, err
	}
	if storeFiles != nil {
		if message.ID, err = newMessageID(); err != nil {
			return nil, err
		}
		message.Attachments, err = storeFiles(ctx, message.ID)
		if err == nil {
			// Scanning files takes time: the right to send may be gone by now.
			err = s.authorizeSend(ctx, channel, userID, req.EncryptionVersion)
		}
	}
	if err == nil {
		err = s.messageRepo.Create(ctx, message)
	}
	if err != nil {
		for _, a := range message.Attachments {
			deleteStoredFile(s.fileDeleter, a.FileURL, a.ThumbURL)
		}
		return nil, err
	}

	s.signMessage(message)
	s.announce(message.ChannelID, ws.OpMessageCreate, message)
	return message, nil
}

// newMessage builds the message a request asks for, with its author, the message it answers and its mentions.
func (s *messageService) newMessage(ctx context.Context, channel *models.Channel, userID string, req *models.CreateMessageRequest) (*models.Message, error) {
	message := &models.Message{
		ChannelID:         channel.ID,
		UserID:            userID,
		EncryptionVersion: req.EncryptionVersion,
		Ciphertext:        req.Ciphertext,
		SenderDeviceID:    req.SenderDeviceID,
		E2EEMetadata:      req.E2EEMetadata,
		Attachments:       []models.Attachment{},
		Reactions:         []models.ReactionGroup{},
		Mentions:          []string{},
		RoleMentions:      []string{},
		// Set transient server_id so clients can route cross-server notifications
		ServerID: channel.ServerID,
	}
	if req.ClientNonce != "" {
		message.ClientNonce = &req.ClientNonce
	}
	if req.StickerID != "" {
		message.Sticker = &models.MessageSticker{ID: req.StickerID}
	}

	if req.ReplyToID != nil && *req.ReplyToID != "" {
		reference, err := s.replyReference(ctx, channel.ID, *req.ReplyToID)
		if err != nil {
			return nil, err
		}
		message.ReplyToID, message.ReferencedMessage = req.ReplyToID, reference
	}

	author, err := s.userRepo.GetByID(ctx, userID)
	if err != nil {
		return nil, fmt.Errorf("failed to get message author: %w", err)
	}
	author.PasswordHash = ""
	message.Author = author

	// E2EE messages have nil Content — payload is in Ciphertext, and the server cannot read its mentions.
	if req.EncryptionVersion == 0 {
		message.Content = &req.Content
		if err := s.setMentions(ctx, message, channel.ServerID); err != nil {
			return nil, err
		}
	}
	return message, nil
}

// replyReference reads the message a reply answers; it must be in the same channel.
func (s *messageService) replyReference(ctx context.Context, channelID, replyToID string) (*models.MessageReference, error) {
	refMsg, err := s.messageRepo.GetByID(ctx, replyToID)
	if errors.Is(err, pkg.ErrNotFound) {
		return nil, fmt.Errorf("%w: referenced message not found", pkg.ErrBadRequest)
	}
	if err != nil {
		return nil, fmt.Errorf("failed to read the referenced message: %w", err)
	}
	if refMsg.ChannelID != channelID {
		return nil, fmt.Errorf("%w: cannot reply to a message in a different channel", pkg.ErrBadRequest)
	}
	return &models.MessageReference{ID: refMsg.ID, Author: refMsg.Author, Content: refMsg.Content, Sticker: refMsg.Sticker != nil}, nil
}

// setMentions fills the message's mentions from its content.
func (s *messageService) setMentions(ctx context.Context, message *models.Message, serverID string) (err error) {
	if message.Mentions, err = s.extractMentions(ctx, *message.Content); err != nil {
		return err
	}
	message.RoleMentions, err = s.extractRoleMentions(ctx, *message.Content, serverID)
	return err
}

// announce sends a stored change to everyone who may read the channel. It takes no context on purpose: the change is
// committed, and a sender who hung up must not keep it from the others.
func (s *messageService) announce(channelID, op string, data any) {
	s.hub.BroadcastToUsers(readersOf(s.channelRepo, s.hub, s.permResolver, channelID), ws.Event{Op: op, Data: data})
}

// Update edits a message. Only the message owner can edit.
func (s *messageService) Update(ctx context.Context, serverID string, id string, userID string, req *models.UpdateMessageRequest) (*models.Message, error) {
	if err := req.Validate(); err != nil {
		return nil, fmt.Errorf("%w: %s", pkg.ErrBadRequest, err.Error())
	}

	message, err := s.messageRepo.GetByID(ctx, id)
	if err != nil {
		return nil, err
	}

	if message.UserID != userID {
		return nil, fmt.Errorf("%w: you can only edit your own messages", pkg.ErrForbidden)
	}
	if message.Sticker != nil {
		return nil, errStickerEdit()
	}

	channel, err := s.channelRepo.GetByID(ctx, message.ChannelID)
	if err != nil {
		return nil, err
	}
	if channel == nil {
		return nil, fmt.Errorf("%w: channel not found", pkg.ErrNotFound)
	}
	// IDOR guard, as in Delete: the route's membership check covers serverID, not the message's server.
	if channel.ServerID != serverID {
		return nil, fmt.Errorf("%w: message does not belong to this server", pkg.ErrForbidden)
	}
	// Authorship alone is not enough: a kicked, banned or send-revoked author must not rewrite what
	// the channel still shows. Same gate as sending.
	channelPerms, err := s.permResolver.ResolveChannelPermissions(ctx, userID, message.ChannelID)
	if err != nil {
		return nil, fmt.Errorf("failed to resolve channel permissions: %w", err)
	}
	if !hasAllPermissions(channelPerms, models.PermViewChannel|models.PermSendMessages) {
		return nil, fmt.Errorf("%w: missing view channel or send messages permission for this channel", pkg.ErrForbidden)
	}
	// An edit writes `content` without touching encryption_version or ciphertext, so a plaintext
	// edit of an encrypted message leaves readable text beside the ciphertext the UI still shows.
	if err := s.enforceServerEncryptionPolicy(ctx, channel.ServerID, req.EncryptionVersion); err != nil {
		return nil, err
	}

	// The edit decides the row's version, not the version it was written at — the server's E2EE
	// setting can have flipped in between. Without this the repo branched on the stored version and
	// wrote the wrong side: a plaintext message edited after E2EE was switched on had its content
	// nulled and no ciphertext saved.
	message.EncryptionVersion = req.EncryptionVersion
	message.Mentions, message.RoleMentions = []string{}, []string{}
	if req.EncryptionVersion == 1 {
		message.Ciphertext = req.Ciphertext
		message.SenderDeviceID = req.SenderDeviceID
		message.E2EEMetadata = req.E2EEMetadata
		message.Content = nil
	} else {
		message.Content = &req.Content
		message.Ciphertext = nil
		message.SenderDeviceID = nil
		message.E2EEMetadata = nil
		if err := s.setMentions(ctx, message, channel.ServerID); err != nil {
			return nil, err
		}
	}

	if err := s.messageRepo.Update(ctx, message); err != nil {
		return nil, err
	}

	s.signMessage(message)
	s.announce(message.ChannelID, ws.OpMessageUpdate, message)
	return message, nil
}

// Delete deletes a message. Owner or MANAGE_MESSAGES permission required.
func (s *messageService) Delete(ctx context.Context, serverID string, id string, userID string, userPermissions models.Permission) error {
	message, err := s.messageRepo.GetByID(ctx, id)
	if err != nil {
		return err
	}

	// IDOR guard: the message's channel must belong to the route's server.
	channel, err := s.channelRepo.GetByID(ctx, message.ChannelID)
	if err != nil {
		return err
	}
	if channel == nil || channel.ServerID != serverID {
		return fmt.Errorf("%w: message does not belong to this server", pkg.ErrForbidden)
	}

	if message.UserID != userID && !userPermissions.Has(models.PermManageMessages) {
		return fmt.Errorf("%w: you can only delete your own messages", pkg.ErrForbidden)
	}

	return s.deleteMessage(ctx, message)
}

// DeleteAsModerator is the report-handling path: the platform admin is usually not a
// member of the server, so the server/permission gates of Delete do not apply.
func (s *messageService) DeleteAsModerator(ctx context.Context, id string) error {
	message, err := s.messageRepo.GetByID(ctx, id)
	if err != nil {
		return err
	}
	return s.deleteMessage(ctx, message)
}

// deleteMessage is the shared core: row and unread counts, announcement, files, quota. The files go last: a delete that
// fails must not leave a message without them.
func (s *messageService) deleteMessage(ctx context.Context, message *models.Message) error {
	// Read before the delete: the attachment rows go with the message.
	attachments, err := s.attachmentRepo.GetByMessageID(ctx, message.ID)
	if err != nil {
		return fmt.Errorf("failed to get attachments: %w", err)
	}
	if err := s.messageRepo.Delete(ctx, message); err != nil {
		return err
	}
	s.announce(message.ChannelID, ws.OpMessageDelete, withPosition(map[string]any{
		"id":         message.ID,
		"channel_id": message.ChannelID,
	}, message.ChangePosition))

	var released int64
	for _, a := range attachments {
		deleteStoredFile(s.fileDeleter, a.FileURL, a.ThumbURL)
		released += models.StoredBytes(a.FileSize, a.ThumbSize)
	}
	if released > 0 {
		if err := s.storageService.Release(context.WithoutCancel(ctx), message.UserID, released); err != nil {
			log.Printf("[message] failed to release storage quota for user %s: %v", message.UserID, err)
		}
	}
	return nil
}

// enrichMessages loads attachments, mentions, role mentions and reactions for a page in one query
// each (avoid N+1), signs avatar and attachment URLs, and turns nil lists into empty ones.
func (s *messageService) enrichMessages(ctx context.Context, messages []models.Message) error {
	if len(messages) == 0 {
		return nil
	}
	messageIDs := make([]string, len(messages))
	for i, m := range messages {
		messageIDs[i] = m.ID
	}

	attachments, err := s.attachmentRepo.GetByMessageIDs(ctx, messageIDs)
	if err != nil {
		return fmt.Errorf("failed to get attachments: %w", err)
	}

	attachmentMap := make(map[string][]models.Attachment)
	for _, a := range attachments {
		SignAttachmentURLs(s.urlSigner, &a)
		attachmentMap[a.MessageID] = append(attachmentMap[a.MessageID], a)
	}

	mentionMap, err := s.mentionRepo.GetByMessageIDs(ctx, messageIDs)
	if err != nil {
		return fmt.Errorf("failed to get mentions: %w", err)
	}

	reactionMap, err := s.reactionRepo.GetByMessageIDs(ctx, messageIDs)
	if err != nil {
		return fmt.Errorf("failed to get reactions: %w", err)
	}

	roleMentionMap, err := s.roleMentionRepo.GetByMessageIDs(ctx, messageIDs)
	if err != nil {
		return fmt.Errorf("failed to get role mentions: %w", err)
	}

	for i := range messages {
		s.signMessageAvatars(&messages[i])
		SignMessageSticker(s.urlSigner, messages[i].Sticker)
		messages[i].Attachments = attachmentMap[messages[i].ID]
		if messages[i].Attachments == nil {
			messages[i].Attachments = []models.Attachment{}
		}
		messages[i].Mentions = mentionMap[messages[i].ID]
		if messages[i].Mentions == nil {
			messages[i].Mentions = []string{}
		}
		messages[i].RoleMentions = roleMentionMap[messages[i].ID]
		if messages[i].RoleMentions == nil {
			messages[i].RoleMentions = []string{}
		}
		messages[i].Reactions = reactionMap[messages[i].ID]
		if messages[i].Reactions == nil {
			messages[i].Reactions = []models.ReactionGroup{}
		}
	}

	return nil
}

// signMessage signs every URL of a message that was just written. Only after the write: the database keeps them unsigned.
func (s *messageService) signMessage(msg *models.Message) {
	s.signMessageAvatars(msg)
	SignMessageSticker(s.urlSigner, msg.Sticker)
	for i := range msg.Attachments {
		SignAttachmentURLs(s.urlSigner, &msg.Attachments[i])
	}
}

// signMessageAvatars signs all avatar URLs embedded in a message (author + referenced message author).
func (s *messageService) signMessageAvatars(msg *models.Message) {
	if msg.Author != nil {
		msg.Author.AvatarURL = s.urlSigner.SignURLPtr(msg.Author.AvatarURL)
	}
	if msg.ReferencedMessage != nil && msg.ReferencedMessage.Author != nil {
		msg.ReferencedMessage.Author.AvatarURL = s.urlSigner.SignURLPtr(msg.ReferencedMessage.Author.AvatarURL)
	}
}

// extractRoleMentions parses <@&roleId> tokens from content and returns role IDs.
// Only includes roles that exist in the server and are mentionable.
func (s *messageService) extractRoleMentions(ctx context.Context, content string, serverID string) ([]string, error) {
	matches := roleMentionRegex.FindAllStringSubmatch(content, -1)
	if len(matches) == 0 {
		return []string{}, nil
	}

	// Load all server roles to validate IDs and check mentionable flag
	roles, err := s.roleRepo.GetAllByServer(ctx, serverID)
	if err != nil {
		return nil, fmt.Errorf("failed to read the roles a message mentions: %w", err)
	}

	roleByID := make(map[string]*models.Role, len(roles))
	for i := range roles {
		roleByID[roles[i].ID] = &roles[i]
	}

	seen := make(map[string]bool)
	roleIDs := []string{}

	for _, match := range matches {
		roleID := match[1]
		if seen[roleID] {
			continue
		}
		seen[roleID] = true

		role, ok := roleByID[roleID]
		if !ok || !role.Mentionable {
			continue
		}
		roleIDs = append(roleIDs, roleID)
	}

	return roleIDs, nil
}

// extractMentions parses <@userId> tokens from content and returns valid user IDs.
// Validates that each user ID exists. Deduplicates results.
func (s *messageService) extractMentions(ctx context.Context, content string) ([]string, error) {
	matches := userMentionRegex.FindAllStringSubmatch(content, -1)
	if len(matches) == 0 {
		return []string{}, nil
	}

	seen := make(map[string]bool)
	userIDs := []string{}

	for _, match := range matches {
		userID := match[1]
		if seen[userID] {
			continue
		}
		seen[userID] = true

		// Validate user exists
		_, err := s.userRepo.GetByID(ctx, userID)
		if errors.Is(err, pkg.ErrNotFound) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("failed to read a user a message mentions: %w", err)
		}
		userIDs = append(userIDs, userID)
	}

	return userIDs, nil
}
