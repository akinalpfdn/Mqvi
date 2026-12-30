package main

import (
	"time"

	"github.com/akinalp/mqvi/config"
	"github.com/akinalp/mqvi/handlers"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/ws"
)

// Handlers holds all HTTP handler instances.
type Handlers struct {
	Auth              *handlers.AuthHandler
	Channel           *handlers.ChannelHandler
	Category          *handlers.CategoryHandler
	Message           *handlers.MessageHandler
	Member            *handlers.MemberHandler
	Role              *handlers.RoleHandler
	Voice             *handlers.VoiceHandler
	VoiceSession      *handlers.VoiceSessionHandler
	NativeSpeech      *handlers.NativeSpeechHandler
	Server            *handlers.ServerHandler
	Invite            *handlers.InviteHandler
	Pin               *handlers.PinHandler
	Search            *handlers.SearchHandler
	ReadState         *handlers.ReadStateHandler
	DM                *handlers.DMHandler
	GroupCalls        *handlers.GroupCallHandler
	GroupChat         *handlers.GroupChatHandler
	GroupDM           *handlers.GroupDMHandler
	Reaction          *handlers.ReactionHandler
	ChannelPermission *handlers.ChannelPermissionHandler
	Friendship        *handlers.FriendshipHandler
	FriendFinder      *handlers.FriendFinderHandler
	Avatar            *handlers.AvatarHandler
	ClientPolicy      *handlers.ClientPolicyHandler
	ClientError       *handlers.ClientErrorHandler
	Admin             *handlers.AdminHandler
	ServerMute        *handlers.ServerMuteHandler
	VoiceModeration   *handlers.VoiceModerationHandler
	ChannelMute       *handlers.ChannelMuteHandler
	DMSettings        *handlers.DMSettingsHandler
	Block             *handlers.BlockHandler
	Report            *handlers.ReportHandler
	Gif               *handlers.GifHandler
	Device            *handlers.DeviceHandler
	E2EE              *handlers.E2EEHandler
	LinkPreview       *handlers.LinkPreviewHandler
	Badge             *handlers.BadgeHandler
	Preferences       *handlers.PreferencesHandler
	DownloadPrompt    *handlers.DownloadPromptHandler
	Guide             *handlers.GuideHandler
	Feedback          *handlers.FeedbackHandler
	Soundboard        *handlers.SoundboardHandler
	Sticker           *handlers.StickerHandler
	StickerModeration *handlers.StickerModerationHandler
	Storage           *handlers.StorageHandler
	LiveKitWebhook    *handlers.LiveKitWebhookHandler
	VoiceMessage      *handlers.VoiceMessageHandler
	CallMedia         *handlers.CallMediaHandler
	CallNotification  *handlers.CallNotificationHandler
	CallMove          *handlers.CallMoveHandler
	P2PHangup         *handlers.P2PHangupHandler
	P2PAlive          *handlers.P2PAliveHandler
	PushToken         *handlers.PushTokenHandler
	SessionProof      *handlers.SessionProofHandler
	Session           *handlers.SessionHandler
	Discovery         *handlers.DiscoveryHandler
	AssetLinks        *handlers.AssetLinksHandler
	AASA              *handlers.AASAHandler
	WS                *ws.Handler
}

func initHandlers(svcs *Services, repos *Repositories, limiters *RateLimiters, hub *ws.Hub, cfg *config.Config, encryptionKey []byte, urlSigner services.FileURLSigner) *Handlers {
	fileLocator := files.NewLocator(cfg.Upload.Dir, cfg.Upload.PublicURL)
	h := &Handlers{
		SessionProof:      handlers.NewSessionProofHandler(svcs.SessionProof, limiters.SessionProof),
		Auth:              handlers.NewAuthHandler(svcs.Auth, limiters.Login, limiters.Register, limiters.ForgotPwd, limiters.ResetPwd, urlSigner, time.Duration(cfg.JWT.FileTokenExpiry)*time.Hour, limiters.CredentialStore),
		Channel:           handlers.NewChannelHandler(svcs.Channel),
		Category:          handlers.NewCategoryHandler(svcs.Category),
		Message:           handlers.NewMessageHandler(svcs.Message, svcs.Upload, svcs.Storage, cfg.Upload.MaxSize, limiters.Message),
		Member:            handlers.NewMemberHandler(svcs.Member),
		Role:              handlers.NewRoleHandler(svcs.Role),
		Voice:             handlers.NewVoiceHandler(svcs.Voice, urlSigner, limiters.ScreenShare, limiters.ScreenShareStop, limiters.NoiseReduction, limiters.MicHealth),
		NativeSpeech:      handlers.NewNativeSpeechHandler(svcs.Voice, limiters.SpeechIP),
		VoiceSession:      handlers.NewVoiceSessionHandler(svcs.Voice, limiters.VoiceSession),
		Server:            handlers.NewServerHandler(svcs.Server),
		Discovery:         handlers.NewDiscoveryHandler(svcs.Discovery, svcs.Server, svcs.Report, svcs.ServerReportUpload, svcs.Storage, urlSigner, cfg.Upload.MaxSize, limiters.Discovery, limiters.Report),
		Invite:            handlers.NewInviteHandler(svcs.Invite),
		Pin:               handlers.NewPinHandler(svcs.Pin),
		Search:            handlers.NewSearchHandler(svcs.Search),
		ReadState:         handlers.NewReadStateHandler(svcs.ReadState, limiters.ChannelRead),
		GroupChat:         handlers.NewGroupChatHandler(svcs.GroupChat, limiters.Message, limiters.GroupActions, cfg.Upload.MaxSize, urlSigner),
		GroupDM:           handlers.NewGroupDMHandler(svcs.GroupDM, limiters.GroupDM, urlSigner),
		DM:                handlers.NewDMHandler(svcs.DM, svcs.DMUpload, svcs.Storage, cfg.Upload.MaxSize, limiters.Message, limiters.DMRead, limiters.DMDelivery),
		Reaction:          handlers.NewReactionHandler(svcs.Reaction),
		ChannelPermission: handlers.NewChannelPermissionHandler(svcs.ChannelPermission),
		Friendship:        handlers.NewFriendshipHandler(svcs.Friendship, limiters.FriendRequests),
		FriendFinder:      handlers.NewFriendFinderHandler(svcs.FriendFinder, limiters.FriendSearch, limiters.FriendSuggestions),
		Avatar:            handlers.NewAvatarHandler(repos.User, svcs.Member, svcs.Server, fileLocator, svcs.UploadPipeline, urlSigner),
		ClientPolicy:      handlers.NewClientPolicyHandler(cfg.ClientVersions.MinAndroid, cfg.ClientVersions.MinIOS),
		ClientError:       handlers.NewClientErrorHandler(svcs.ClientError, limiters.ClientError, limiters.ClientRenderCrash, limiters.ClientErrorDaily),
		Admin:             handlers.NewAdminHandler(svcs.LiveKitAdmin, svcs.MetricsHistory, svcs.AdminUser, svcs.AdminServer, svcs.Server, svcs.Report, svcs.ReportModeration, svcs.AppLog, svcs.SettingsBadge, svcs.Voice),
		ServerMute:        handlers.NewServerMuteHandler(svcs.ServerMute),
		VoiceModeration:   handlers.NewVoiceModerationHandler(svcs.VoiceModeration),
		ChannelMute:       handlers.NewChannelMuteHandler(svcs.ChannelMute),
		DMSettings:        handlers.NewDMSettingsHandler(svcs.DMSettings),
		Block:             handlers.NewBlockHandler(svcs.Block),
		Report:            handlers.NewReportHandler(svcs.Report, svcs.ReportUpload, svcs.Storage, cfg.Upload.MaxSize, limiters.Report, urlSigner),
		Gif:               handlers.NewGifHandler(cfg.Klipy.APIKey),
		AssetLinks:        handlers.NewAssetLinksHandler(cfg.AppLinks.AndroidPackage, cfg.AppLinks.AndroidFingerprints),
		AASA:              handlers.NewAASAHandler(cfg.AppLinks.IOSAppID),
		Device:            handlers.NewDeviceHandler(svcs.Device),
		E2EE:              handlers.NewE2EEHandler(svcs.E2EE),
		LinkPreview:       handlers.NewLinkPreviewHandler(svcs.LinkPreview),
		Badge:             handlers.NewBadgeHandler(svcs.Badge, svcs.UploadPipeline),
		Preferences:       handlers.NewPreferencesHandler(svcs.Preferences),
		DownloadPrompt:    handlers.NewDownloadPromptHandler(repos.User),
		Guide:             handlers.NewGuideHandler(svcs.Guide),
		Feedback:          handlers.NewFeedbackHandler(svcs.Feedback, svcs.FeedbackUpload, svcs.Storage, svcs.SettingsBadge, cfg.Upload.MaxSize, limiters.Feedback, svcs.AppLog, urlSigner),
		Soundboard:        handlers.NewSoundboardHandler(svcs.Soundboard, svcs.Storage, cfg.Upload.MaxSize, urlSigner, limiters.CallSound),
		Sticker:           handlers.NewStickerHandler(svcs.Sticker, limiters.StickerUpload, limiters.StickerChange),
		StickerModeration: handlers.NewStickerModerationHandler(svcs.StickerModeration),
		Storage:           handlers.NewStorageHandler(svcs.Storage),
		LiveKitWebhook:    handlers.NewLiveKitWebhookHandler(repos.LiveKit, encryptionKey, svcs.AppLog, svcs.Voice, svcs.Voice, svcs.GroupCalls),
		VoiceMessage:      handlers.NewVoiceMessageHandler(svcs.VoiceMessage, svcs.UploadPipeline, limiters.Message, cfg.Upload.MaxSize),
		CallNotification:  handlers.NewCallNotificationHandler(svcs.P2PCall, limiters.AliveIP),
		CallMedia:         handlers.NewCallMediaHandler(svcs.P2PCall, limiters.CallMedia, limiters.ScreenShare, limiters.ScreenShareStop),
		CallMove:          handlers.NewCallMoveHandler(svcs.P2PCall, limiters.CallMove, limiters.CallCurrent, limiters.AliveIP),
		P2PHangup:         handlers.NewP2PHangupHandler(svcs.P2PCall, limiters.Hangup),
		P2PAlive:          handlers.NewP2PAliveHandler(svcs.P2PCall, limiters.AliveIP),
		PushToken:         handlers.NewPushTokenHandler(svcs.PushToken),
		Session:           handlers.NewSessionHandler(svcs.Session, limiters.SessionRevoke),
		WS:                ws.NewHandler(hub, svcs.Auth, nil, svcs.Voice, repos.User, repos.Server, svcs.ServerMute, svcs.ChannelMute, urlSigner),
	}
	// Re-deliver a ringing incoming call to a receiver on (re)connect (offline/push tap).
	h.GroupCalls = handlers.NewGroupCallHandler(h.GroupDM, svcs.GroupCalls)
	if svcs.GroupCalls.Enabled() {
		h.WS.EnableGroupCalls()
	}
	h.WS.SetIncomingCallProvider(svcs.P2PCall)
	// A connection claiming native call media is believed only if this device registered a VoIP token.
	h.WS.SetNativeDeviceChecker(svcs.PushToken)
	// Friends and DM partners get presence even with no server in common — see PHASE-56.
	h.WS.SetPresencePeerProvider(repos.Friendship)
	// Bound what one account can cost at the WS door: concurrent sockets, and handshake rate.
	h.WS.SetConnectionLimits(cfg.WSLimits.MaxConnectionsPerUser, cfg.WSLimits.ConnectsPerMinute)
	return h
}
