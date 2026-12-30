package main

import (
	"context"
	"database/sql"
	"log"
	"time"

	"github.com/akinalp/mqvi/config"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/antivirus"
	"github.com/akinalp/mqvi/pkg/apns"
	"github.com/akinalp/mqvi/pkg/email"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/pkg/geoip"
	"github.com/akinalp/mqvi/pkg/password"
	"github.com/akinalp/mqvi/pkg/push"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/ws"
)

// Services holds all service instances.
type Services struct {
	Auth               services.AuthService
	SessionProof       *services.SessionProof
	Server             services.ServerService
	Channel            services.ChannelService
	Category           services.CategoryService
	Message            services.MessageService
	Upload             services.UploadService
	DMUpload           services.DMUploadService
	UploadPipeline     services.UploadPipeline
	Member             services.MemberService
	Role               services.RoleService
	Voice              services.VoiceService
	Invite             services.InviteService
	Pin                services.PinService
	Search             services.SearchService
	ReadState          services.ReadStateService
	DM                 services.DMService
	GroupCalls         *services.GroupCalls
	GroupChat          *services.GroupChat
	GroupDM            *services.GroupDMMembership
	Reaction           services.ReactionService
	ChannelPermission  services.ChannelPermissionService
	Friendship         services.FriendshipService
	FriendFinder       services.FriendFinderService
	LiveKitAdmin       services.LiveKitAdminService
	P2PCall            *services.P2PCallService
	MetricsHistory     services.MetricsHistoryService
	ServerMute         services.ServerMuteService
	VoiceModeration    services.VoiceModerationService
	ChannelMute        services.ChannelMuteService
	DMSettings         services.DMSettingsService
	Block              services.BlockService
	Report             services.ReportService
	ReportModeration   services.ReportModerationService
	ReportUpload       services.ReportUploadService
	ServerReportUpload services.ServerReportUploadService
	AdminUser          services.AdminUserService
	AdminServer        services.AdminServerService
	Device             services.DeviceService
	E2EE               services.E2EEService
	LinkPreview        services.LinkPreviewService
	Badge              services.BadgeService
	Preferences        services.PreferencesService
	AppLog             services.AppLogService
	ClientError        *services.ClientErrorService
	Feedback           services.FeedbackService
	FeedbackUpload     services.FeedbackUploadService
	Soundboard         services.SoundboardService
	Sticker            services.StickerService
	StickerModeration  services.StickerModerationService
	Storage            services.StorageService
	Cleanup            services.CleanupService
	SettingsBadge      services.SettingsBadgeService
	VoiceMessage       services.VoiceMessageService
	PushToken          services.PushTokenService
	Session            services.SessionService
	Push               services.PushNotifier
	Discovery          services.DiscoveryService
	Guide              services.GuideService
	EmailSender        email.EmailSender
}

type RateLimiters struct {
	Login     *ratelimit.LoginRateLimiter
	Message   *ratelimit.MessageRateLimiter
	Register  *ratelimit.LoginRateLimiter
	ForgotPwd *ratelimit.LoginRateLimiter
	ResetPwd  *ratelimit.LoginRateLimiter
	Feedback  *ratelimit.MessageRateLimiter
	// User + server reports: each one emails every platform admin.
	Report    *ratelimit.MessageRateLimiter
	CallMedia *ratelimit.MessageRateLimiter
	CallSound *ratelimit.MessageRateLimiter
	// Sticker uploads (each one is scanned and stored), and every other change to a user's packs.
	StickerUpload *ratelimit.MessageRateLimiter
	StickerChange *ratelimit.MessageRateLimiter
	// Looking people up while typing, the suggestions (reading and crossing out), and sending friend requests.
	FriendSearch      *ratelimit.MessageRateLimiter
	FriendSuggestions *ratelimit.MessageRateLimiter
	FriendRequests    *ratelimit.MessageRateLimiter
	// Moving a running call to another device, and reading the running call (each accept and connect).
	CallMove    *ratelimit.MessageRateLimiter
	CallCurrent *ratelimit.MessageRateLimiter
	// Keyed call hang-ups, per IP: the route has no session to limit by.
	Hangup *ratelimit.MessageRateLimiter
	// Anonymous native upgrade checks have their own IP budget.
	SessionProof *ratelimit.LoginRateLimiter
	// Keyed call keep-alives from Android's native call engine: a broad per-IP ceiling only.
	AliveIP   *ratelimit.MessageRateLimiter
	SpeechIP  *ratelimit.MessageRateLimiter
	Discovery *ratelimit.MessageRateLimiter
	// Screen-share token minting. Every call costs either a 4-hour JWT or an app_logs row, and
	// nothing else bounded it.
	ScreenShare *ratelimit.MessageRateLimiter
	// Screen-share stop reports. Not the token bucket: a share that keeps dying would spend it on
	// reports and lock its user out of the next attempt.
	ScreenShareStop *ratelimit.MessageRateLimiter
	// Its own bucket: this report follows no minted credential and a processor swap is cheap to
	// trigger, so it must not be able to spend the screen-share budget.
	NoiseReduction *ratelimit.MessageRateLimiter
	MicHealth      *ratelimit.MessageRateLimiter
	// An app's own call over HTTP: a leave replayed after a half-open socket, and "whose call is
	// this" after a drop. A few per drop at most; a loop is what this stops.
	VoiceSession *ratelimit.MessageRateLimiter
	GroupActions *ratelimit.MessageRateLimiter
	GroupDM      *ratelimit.MessageRateLimiter
	// Mark-read gets its own buckets, and DM and channel get one EACH. Not the message limiter:
	// marking a conversation read must not spend the budget needed to send a message. And not one
	// shared read bucket either — MessageRateLimiter keys on the user, so a busy channel would
	// spend the same tokens the DM watermark needs, and a 429 there means the phone buzzes for a
	// DM being read on the desktop.
	DMRead      *ratelimit.MessageRateLimiter
	ChannelRead *ratelimit.MessageRateLimiter
	// DMDelivery is the double tick's own bucket. Every connected device reports what it received,
	// so in a busy conversation it fires as often as mark-read; sharing that bucket let delivery
	// reports spend the tokens mark-read needs and hold read state back for the cooldown.
	DMDelivery *ratelimit.MessageRateLimiter
	// SessionRevoke caps devices-screen sign-outs per user.
	SessionRevoke *ratelimit.LoginRateLimiter
	// CredentialStore caps "remember me" failure reports per user.
	CredentialStore *ratelimit.MessageRateLimiter
	// Client error reports, per IP: the route is public, so the IP is all there is to limit by.
	// Render crashes have their own bucket (see ClientErrorHandler).
	ClientError       *ratelimit.MessageRateLimiter
	ClientRenderCrash *ratelimit.MessageRateLimiter
	ClientErrorDaily  *ratelimit.MessageRateLimiter
}

type serviceHub interface {
	ws.EventPublisher
	services.CallSessionReader
	services.GroupCallSockets
	services.SoundboardHub
}

// initServices creates all services. Order matters:
// channelPermService -> voiceService/messageService (dependency)
// voiceService/p2pCallService -> before Hub callbacks (closure scoping)
func initServices(db *sql.DB, repos *Repositories, hub serviceHub, cfg *config.Config, encryptionKey []byte, urlSigner services.FileURLSigner, locator geoip.Locator) (*Services, *RateLimiters, services.MetricsCollector) {
	// File locator: single source of truth for upload paths and URLs.
	fileLocator := files.NewLocator(cfg.Upload.Dir, cfg.Upload.PublicURL)

	// Storage quota service
	storageService := services.NewStorageService(repos.Storage, cfg.Upload.DefaultQuotaBytes)
	appLogService := services.NewAppLogService(repos.AppLog)
	avScanner := antivirus.NewClamAVScanner(cfg.Antivirus.ClamAVAddr, time.Duration(cfg.Antivirus.TimeoutSeconds)*time.Second)
	uploadPipeline := services.NewUploadPipeline(fileLocator, avScanner, repos.ScanHashCache, appLogService, cfg.Antivirus)

	// File cleanup service (bulk file deletion + quota release for cascading deletes).
	// Cleanup repo enables the retry queue so failed disk deletes get re-attempted
	// daily by the embedded cleanup worker (Phase 16 P3).
	fileCleanupService := services.NewFileCleanupService(db, fileLocator, storageService, repos.LiveKit, repos.Cleanup)

	// Order-sensitive services
	channelPermService := services.NewChannelPermissionService(
		repos.ChannelPermission, repos.Role, repos.Channel, hub, hub,
	)
	voiceService := services.NewVoiceService(
		repos.Channel, repos.LiveKit, repos.LiveKit, channelPermService, hub, hub, channelPermService, hub, repos.Server, encryptionKey, urlSigner,
		repos.Server, repos.LiveKit, services.WithExplicitPlatformRooms(),
	)
	callRooms, ringActions, mediaErr := initCallMedia(repos, cfg.CallGraceWindow, encryptionKey)
	if mediaErr != nil {
		const warning = "DM and group calls disabled: no usable platform LiveKit configuration"
		log.Printf("[main] WARN %s: %v", warning, mediaErr)
		appLogService.Log(models.LogLevelWarn, models.LogCategoryLiveKit, nil, nil, warning, nil)
	}
	p2pCallService := services.NewP2PCallService(
		repos.Friendship, repos.User, hub, urlSigner, cfg.CallGraceWindow,
		callRooms, hub, voiceService, ringActions,
	)

	// Email service (optional)
	var emailSender email.EmailSender
	if cfg.Email.ResendAPIKey != "" && cfg.Email.FromEmail != "" && cfg.Email.AppURL != "" {
		emailSender = email.NewResendSender(cfg.Email.ResendAPIKey, cfg.Email.FromEmail, cfg.Email.AppURL)
		log.Printf("[main] email service enabled (from=%s)", cfg.Email.FromEmail)
	} else {
		log.Println("[main] email service disabled (RESEND_API_KEY, RESEND_FROM or APP_URL not set)")
	}

	// Remaining services (order-independent)
	inviteService := services.NewInviteService(repos.Invite, repos.Server, urlSigner)
	var breachChecker password.BreachChecker = password.NoopChecker{}
	if cfg.PasswordBreachCheck {
		breachChecker = password.NewHIBPChecker()
	}

	authService := services.NewAuthService(
		repos.User, repos.Session, repos.ResetToken, hub, emailSender, breachChecker, locator,
		cfg.JWT.Secret, encryptionKey, cfg.JWT.AccessTokenExpiry, cfg.JWT.RefreshTokenExpiry, cfg.JWT.FileTokenExpiry,
	)
	channelService := services.NewChannelService(repos.Channel, repos.Category, hub, channelPermService, voiceService, voiceService, fileCleanupService, hub, channelPermService)
	categoryService := services.NewCategoryService(repos.Category, hub)
	messageService := services.NewMessageService(
		repos.Message, repos.Attachment, repos.Channel, repos.User,
		repos.Mention, repos.RoleMention, repos.Role, repos.Reaction,
		hub, channelPermService, urlSigner, fileLocator, storageService, repos.Server,
	)
	uploadService := services.NewUploadService(uploadPipeline, cfg.Upload.MaxSize)
	memberService := services.NewMemberService(repos.User, repos.Role, repos.Ban, repos.Server, hub, voiceService, voiceService, voiceService, urlSigner)
	roleService := services.NewRoleService(repos.Role, repos.User, hub)

	// Wire live mid-call voice permission enforcement (S3). Post-construction because
	// voiceService is built after channelPermService (its permission resolver).
	channelPermService.SetVoiceEnforcer(voiceService)
	roleService.SetVoiceEnforcer(voiceService)
	memberService.SetVoiceEnforcer(voiceService)

	// Wire permission-cache invalidation: role perm edits/deletes and member role changes
	// must drop stale cached perms so join/send gates see the change immediately (not ≤30s late).
	roleService.SetPermCacheInvalidator(channelPermService)
	memberService.SetPermCacheInvalidator(channelPermService)
	serverService := services.NewServerService(
		db, repos.Server, repos.LiveKit, repos.Channel,
		repos.Category, repos.User, repos.Ban, repos.JoinRequest, inviteService, hub, voiceService, encryptionKey, urlSigner, fileCleanupService, memberService,
	)
	livekitAdminService := services.NewLiveKitAdminService(
		repos.LiveKit, repos.Server, repos.User, repos.Channel,
		voiceService, encryptionKey, cfg.HetznerAPIToken, urlSigner,
		cfg.Upload.DefaultQuotaBytes,
	)
	pinService := services.NewPinService(repos.Pin, repos.Message, repos.Channel, hub, channelPermService, urlSigner)
	searchService := services.NewSearchService(repos.Search, repos.Channel, channelPermService, urlSigner)
	readStateService := services.NewReadStateService(repos.ReadState, channelPermService)

	// BlockService before DMService (DMService uses it as BlockChecker)
	relations := services.NewRelations(repos.Friendship, hub)
	blockService := services.NewBlockService(repos.Friendship, repos.User, hub, urlSigner, p2pCallService, relations)

	// DMSettingsService before DMService (DMService uses it as DMSettingsUnhider)
	dmSettingsService := services.NewDMSettingsService(repos.DMSettings, repos.DM, hub)

	friendshipService := services.NewFriendshipService(repos.Friendship, repos.User, hub, urlSigner, relations)
	dmService := services.NewDMService(repos.DM, repos.User, hub, blockService, friendshipService, dmSettingsService, urlSigner, fileLocator, storageService, relations)
	friendshipService.SetDMAcceptor(dmService) // auto-accept pending DMs when friendship is accepted
	p2pCallService.SetCallLogger(dmService)    // P2P calls write a call-log entry into the DM history

	// Push notifications (FCM) — optional. A missing/invalid credentials file yields
	// a disabled (no-op) sender; the server still starts.
	pushSender, err := push.NewSender(context.Background(), cfg.Push.CredentialsFile)
	if err != nil {
		log.Printf("[main] push notifications disabled: %v", err)
	} else if pushSender.Enabled() {
		log.Println("[main] push notifications enabled (FCM)")
	} else {
		log.Println("[main] push notifications disabled (no credentials file)")
	}
	apnsSender, err := apns.NewSender(apns.Config{
		KeyPath:    cfg.Push.APNs.KeyPath,
		KeyID:      cfg.Push.APNs.KeyID,
		TeamID:     cfg.Push.APNs.TeamID,
		BundleID:   cfg.Push.APNs.BundleID,
		Production: cfg.Push.APNs.Production,
	})
	if err != nil {
		log.Printf("[main] APNs VoIP (iOS calls) disabled: %v", err)
	} else if apnsSender.Enabled() {
		log.Println("[main] APNs VoIP enabled (iOS CallKit)")
	}
	pushService := services.NewPushService(pushSender, apnsSender, repos.PushToken, repos.User, hub, repos.DM, cfg.Push, ringActions, appLogService)
	dmService.SetPushNotifier(pushService)
	p2pCallService.SetPushNotifier(pushService)
	dmUploadService := services.NewDMUploadService(uploadPipeline, cfg.Upload.MaxSize)
	reactionService := services.NewReactionService(repos.Reaction, repos.Message, repos.Channel, hub, channelPermService)
	serverMuteService := services.NewServerMuteService(repos.ServerMute)
	// Every join, token and permission rebuild reads the stored flags; without this the voice service sees none.
	voiceService.SetVoiceModerationReader(repos.VoiceModeration)
	voiceModerationService := services.NewVoiceModerationService(repos.VoiceModeration, repos.Role, repos.Server, voiceService, hub)
	channelMuteService := services.NewChannelMuteService(repos.ChannelMute)
	groupChat := services.NewGroupChat(db, hub, pushService, uploadPipeline, cfg.Upload.MaxSize, storageService)
	reportService := services.NewReportService(repos.Report, repos.ServerReport, repos.User, repos.Server, repos.Role, repos.Message, repos.DM, repos.VoiceMessage, channelPermService, voiceService, urlSigner, emailSender)
	reportUploadService := services.NewReportUploadService(repos.Report, uploadPipeline, cfg.Upload.MaxSize)
	serverReportUploadService := services.NewServerReportUploadService(repos.ServerReport, uploadPipeline, cfg.Upload.MaxSize)

	deviceService := services.NewDeviceService(repos.Device, hub)
	e2eeService := services.NewE2EEService(repos.E2EEBackup, repos.GroupSession, channelPermService, hub, repos.Channel, hub, channelPermService)
	pushTokenService := services.NewPushTokenService(repos.PushToken)
	sessionService := services.NewSessionService(repos.Session, hub)

	adminUserService := services.NewAdminUserService(db, repos.User, repos.Session, repos.Server, hub, voiceService, emailSender, fileCleanupService,
		services.NewConversationNotifier(hub, repos.Channel, channelPermService, repos.DM))
	adminServerService := services.NewAdminServerService(repos.Server, repos.User, repos.LiveKit, hub, voiceService, emailSender, fileCleanupService)
	discoveryService := services.NewDiscoveryService(repos.Discovery, hub, urlSigner)
	guideService := services.NewGuideService(repos.Guide)

	linkPreviewService := services.NewLinkPreviewService(repos.LinkPreview)
	badgeService := services.NewBadgeService(repos.Badge, hub)
	preferencesService := services.NewPreferencesService(repos.Preferences)
	metricsHistoryService := services.NewMetricsHistoryService(repos.MetricsHistory, repos.LiveKit)
	feedbackService := services.NewFeedbackService(repos.Feedback, repos.User, fileLocator, storageService, emailSender)
	settingsBadgeService := services.NewSettingsBadgeService(repos.User, repos.Feedback, repos.Report)
	voiceMessageService := services.NewVoiceMessageService(repos.VoiceMessage, voiceService, hub, urlSigner, fileLocator, channelPermService)
	groupDM := services.NewGroupDMMembership(db, repos.GroupDM, hub, uploadPipeline)
	groupCalls := services.NewGroupCalls(db, p2pCallService, hub, pushService)
	groupCalls.BindMembership(groupDM, groupChat)
	reportModerationService := services.NewReportModerationService(repos.Report, messageService, dmService, voiceMessageService, groupChat)
	// Wipe ephemeral voice chat when the last participant leaves the channel.
	// 5-minute timeout so a hung DB call can't leak the goroutine indefinitely.
	voiceService.SetOnChannelEmpty(func(channelID string, session int64) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
		defer cancel()
		voiceMessageService.CleanupChannel(ctx, channelID, session)
	})
	feedbackUploadService := services.NewFeedbackUploadService(repos.Feedback, uploadPipeline, cfg.Upload.MaxSize)
	soundboardService := services.NewSoundboardService(
		repos.Soundboard, repos.User, hub, p2pCallService, voiceService, channelPermService,
		uploadPipeline, cfg.Upload.MaxSize, urlSigner, storageService,
	)
	metricsCollector := services.NewMetricsCollector(
		repos.LiveKit, repos.MetricsHistory,
		5*time.Minute,
		30,
		cfg.HetznerAPIToken,
		voiceService,
	)
	cleanupService := services.NewCleanupService(
		db, repos.ChangeLog, repos.UnusedStickers, repos.Cleanup, repos.ScanHashCache,
		repos.User, repos.Server, repos.Session,
		adminUserService, adminServerService,
		fileLocator, appLogService,
		cfg.Upload.Dir,
		time.Duration(cfg.Antivirus.CleanCacheTTLHours)*time.Hour,
		time.Duration(cfg.Antivirus.InfectedCacheTTLDays)*24*time.Hour,
	)

	// Rate limiters
	loginLimiter := ratelimit.NewLoginRateLimiter(5, 2*time.Minute)
	// 15 messages per 7 s, then a 15 s cooldown. 5 per 5 s was easy to trip in an ordinary quick
	// back-and-forth (user decision, 2026-10-22); a flood still stops at about two a second.
	messageLimiter := ratelimit.NewMessageRateLimiter(15, 7*time.Second, 15*time.Second)
	// 5 per 2 min per IP, like login: a whole office shares one address (user decision, 2026-12-10).
	registerLimiter := ratelimit.NewLoginRateLimiter(5, 2*time.Minute)
	forgotPwdLimiter := ratelimit.NewLoginRateLimiter(5, 2*time.Minute)
	resetPwdLimiter := ratelimit.NewLoginRateLimiter(5, 5*time.Minute)                   // 5 reset attempts per 5 min per IP
	feedbackLimiter := ratelimit.NewMessageRateLimiter(2, 1*time.Minute, 30*time.Second) // 2 feedback per min, 30s cooldown
	hangupLimiter := ratelimit.NewMessageRateLimiter(30, 1*time.Minute, 30*time.Second)  // 30 keyed hang-ups per min per IP
	// Keyed keep-alives (POST /api/calls/{id}/alive). Each side of an Android DM call sends one per
	// keep-alive interval (services.KeepAliveIntervalFor: a quarter of the grace window, 5 s by
	// default) for the whole call, plus a retry per failed attempt. There is deliberately no
	// per-call cap: both sides share a call id, and anyone who learns the id could fill the cap and
	// hang the call up. A request with a wrong key costs one map lookup; floods are bounded by the
	// handler's UUID check and this per-IP ceiling (~50 calls behind one address). The cooldown is
	// one default interval, so a tripped ceiling costs at most a couple of keep-alives.
	aliveIPLimiter := ratelimit.NewMessageRateLimiter(600, 1*time.Minute, 5*time.Second)
	discoveryLimiter := ratelimit.NewMessageRateLimiter(60, 1*time.Minute, 10*time.Second) // 60 discovery browse/search/join per min per user
	// Reports: 5 per 10 min per user. Cooldown equals the window on purpose — Allow restarts the
	// window when a cooldown ends, so a shorter cooldown would make the real rate 5 per cooldown.
	reportLimiter := ratelimit.NewMessageRateLimiter(5, 10*time.Minute, 10*time.Minute)
	// An authenticated, user-initiated credential mint. Generous on purpose —
	// a share that fails makes people retry, and those are the users we least want to lock out.
	screenShareLimiter := ratelimit.NewMessageRateLimiter(20, 1*time.Minute, 30*time.Second)
	// Tighter than the screen-share bucket: a client with a real problem reports once per attach,
	// and an attach only happens on a mode change or a track publish. Ten a minute is already far
	// more than any honest client produces.
	noiseReductionLimiter := ratelimit.NewMessageRateLimiter(10, 1*time.Minute, 30*time.Second)
	// Two rows per mic episode at most, and an episode needs eight seconds of a dead mic to open.
	// Six a minute is far above that; it only stops a loop.
	micHealthLimiter := ratelimit.NewMessageRateLimiter(6, 1*time.Minute, 30*time.Second)
	// One report per share that ends without the stop button. A user retrying a broken share every
	// few seconds stays well inside this; a loop does not.
	screenShareStopLimiter := ratelimit.NewMessageRateLimiter(20, 1*time.Minute, 30*time.Second)
	// Both clients coalesce mark-read to at most ~1/s per conversation, so even a split view with
	// several chats open and the window being focused repeatedly stays far under this. A loop does
	// not. Separate buckets so neither path can spend the other's tokens.
	dmReadLimiter := ratelimit.NewMessageRateLimiter(30, 10*time.Second, 10*time.Second)
	channelReadLimiter := ratelimit.NewMessageRateLimiter(30, 10*time.Second, 10*time.Second)
	// Clients coalesce delivery to ~1/s per conversation, and each of a user's devices reports.
	dmDeliveryLimiter := ratelimit.NewMessageRateLimiter(60, 10*time.Second, 10*time.Second)

	svcs := &Services{
		Auth:               authService,
		SessionProof:       services.NewSessionProof(repos.Session, cfg.Email.AppURL),
		Server:             serverService,
		Channel:            channelService,
		Category:           categoryService,
		Message:            messageService,
		Upload:             uploadService,
		DMUpload:           dmUploadService,
		UploadPipeline:     uploadPipeline,
		Member:             memberService,
		Role:               roleService,
		Voice:              voiceService,
		Invite:             inviteService,
		Pin:                pinService,
		Search:             searchService,
		ReadState:          readStateService,
		DM:                 dmService,
		GroupChat:          groupChat,
		GroupDM:            groupDM,
		GroupCalls:         groupCalls,
		Reaction:           reactionService,
		ChannelPermission:  channelPermService,
		Friendship:         friendshipService,
		FriendFinder:       services.NewFriendFinderService(repos.FriendFinder, hub, urlSigner),
		LiveKitAdmin:       livekitAdminService,
		P2PCall:            p2pCallService,
		MetricsHistory:     metricsHistoryService,
		ServerMute:         serverMuteService,
		VoiceModeration:    voiceModerationService,
		ChannelMute:        channelMuteService,
		DMSettings:         dmSettingsService,
		Block:              blockService,
		Report:             reportService,
		ReportModeration:   reportModerationService,
		ReportUpload:       reportUploadService,
		ServerReportUpload: serverReportUploadService,
		AdminUser:          adminUserService,
		AdminServer:        adminServerService,
		Device:             deviceService,
		E2EE:               e2eeService,
		LinkPreview:        linkPreviewService,
		Badge:              badgeService,
		Preferences:        preferencesService,
		AppLog:             appLogService,
		ClientError:        services.NewClientErrorService(appLogService),
		Feedback:           feedbackService,
		FeedbackUpload:     feedbackUploadService,
		Soundboard:         soundboardService,
		Sticker:            services.NewStickerService(repos.Sticker, channelPermService, uploadPipeline, hub, urlSigner),
		StickerModeration:  services.NewStickerModerationService(repos.StickerModeration, fileLocator, fileCleanupService, hub, urlSigner, appLogService),
		Storage:            storageService,
		Cleanup:            cleanupService,
		SettingsBadge:      settingsBadgeService,
		VoiceMessage:       voiceMessageService,
		PushToken:          pushTokenService,
		Session:            sessionService,
		Discovery:          discoveryService,
		Guide:              guideService,
		Push:               pushService,
		EmailSender:        emailSender,
	}

	limiters := &RateLimiters{
		Login:     loginLimiter,
		Message:   messageLimiter,
		Register:  registerLimiter,
		ForgotPwd: forgotPwdLimiter,
		ResetPwd:  resetPwdLimiter,
		Feedback:  feedbackLimiter,
		Report:    reportLimiter,
		// An import brings in hundreds of pictures in one go, one request each.
		StickerUpload: ratelimit.NewMessageRateLimiter(1000, time.Minute, 15*time.Second),
		StickerChange: ratelimit.NewMessageRateLimiter(120, time.Minute, 15*time.Second),
		// The app asks at most every 200 ms while somebody types, so only a script gets here.
		FriendSearch:      ratelimit.NewMessageRateLimiter(300, time.Minute, 10*time.Second),
		FriendSuggestions: ratelimit.NewMessageRateLimiter(60, time.Minute, 10*time.Second),
		FriendRequests:    ratelimit.NewMessageRateLimiter(100, 5*time.Minute, time.Minute),
		CallSound:         ratelimit.NewMessageRateLimiter(5, 5*time.Second, 5*time.Second),
		CallMedia:         ratelimit.NewMessageRateLimiter(30, time.Minute, 30*time.Second),
		CallMove:          ratelimit.NewMessageRateLimiter(10, time.Minute, 15*time.Second),
		CallCurrent:       ratelimit.NewMessageRateLimiter(60, time.Minute, 15*time.Second),
		Hangup:            hangupLimiter,
		SessionProof:      ratelimit.NewLoginRateLimiter(120, time.Minute),
		AliveIP:           aliveIPLimiter,
		SpeechIP:          ratelimit.NewMessageRateLimiter(600, time.Minute, 5*time.Second),
		Discovery:         discoveryLimiter,
		ScreenShare:       screenShareLimiter,
		ScreenShareStop:   screenShareStopLimiter,
		NoiseReduction:    noiseReductionLimiter,
		MicHealth:         micHealthLimiter,
		VoiceSession:      ratelimit.NewMessageRateLimiter(30, 1*time.Minute, 30*time.Second),
		DMRead:            dmReadLimiter,
		GroupActions:      ratelimit.NewMessageRateLimiter(60, 10*time.Second, 3*time.Second),
		GroupDM:           ratelimit.NewMessageRateLimiter(20, time.Minute, 15*time.Second),
		ChannelRead:       channelReadLimiter,
		DMDelivery:        dmDeliveryLimiter,
		SessionRevoke:     ratelimit.NewLoginRateLimiter(10, time.Minute),
		// A real failure reports once per login attempt; a handful an hour is plenty.
		CredentialStore: ratelimit.NewMessageRateLimiter(5, time.Hour, time.Hour),
		// Two batches (up to ten reports) a minute per IP per class (ordinary or media): under the service's global cap of 20, so
		// one client cannot spend everyone's budget, yet a session with a second batch is not cut off.
		ClientError: ratelimit.NewMessageRateLimiter(2, time.Minute, time.Minute),
		// Five single-report render crashes a minute per IP: the error boundary reloads up to three
		// times on a deterministic crash, and users behind one NAT share the bucket.
		ClientRenderCrash: ratelimit.NewMessageRateLimiter(5, time.Minute, time.Minute),
		// Thirty requests a day per IP per class. Media and ordinary failures cannot use crash slots.
		ClientErrorDaily: ratelimit.NewMessageRateLimiter(30, 24*time.Hour, 24*time.Hour),
	}

	return svcs, limiters, metricsCollector
}

func initCallMedia(repos *Repositories, grace time.Duration, encryptionKey []byte) (services.CallRooms, *services.RingActions, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	rooms, err := services.NewCallRooms(ctx, repos.LiveKit, encryptionKey)
	if err != nil {
		return nil, nil, err
	}
	var actions *services.RingActions
	if grace > 0 {
		actions = services.NewRingActions(repos.PushToken, repos.Session)
	}
	return rooms, actions, nil
}
