package services

import (
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/akinalp/mqvi/models"
)

// Only signed-in clients can emit these events. APNs is exclusively server-reported.
// Never store free text (including message, route and stack) for media diagnostics.
var mediaEvents = map[string]models.LogCategory{
	"callkit.answer.failed":             models.LogCategoryCallKit,
	"callkit.start.failed":              models.LogCategoryCallKit,
	"callkit.answer.permission_denied":  models.LogCategoryCallKit,
	"callkit.token.missing":             models.LogCategoryCallKit,
	"video.state.failed":                models.LogCategoryVideo,
	"voice.push.setup_failed":           models.LogCategoryVoice,
	"callkit.incoming.refused":          models.LogCategoryCallKit,
	"callkit.cancel.refused":            models.LogCategoryCallKit,
	"callkit.token.invalidated":         models.LogCategoryCallKit,
	"callkit.token.read_failed":         models.LogCategoryCallKit,
	"callkit.voip.registration_failed":  models.LogCategoryCallKit,
	"callkit.voip.retries_exhausted":    models.LogCategoryCallKit,
	"callkit.voip.bind_failed":          models.LogCategoryCallKit,
	"callkit.listener.failed":           models.LogCategoryCallKit,
	"callkit.audio.failed":              models.LogCategoryCallKit,
	"callkit.end.failed":                models.LogCategoryCallKit,
	"callkit.mute.failed":               models.LogCategoryCallKit,
	"callkit.channel_start.failed":      models.LogCategoryCallKit,
	"callkit.channel_end.failed":        models.LogCategoryCallKit,
	"callkit.channel_mute.failed":       models.LogCategoryCallKit,
	"voice.ringback.failed":             models.LogCategoryVoice,
	"voice.ringback.suspended":          models.LogCategoryVoice,
	"voice.push.registration_failed":    models.LogCategoryVoice,
	"voice.push.bind_failed":            models.LogCategoryVoice,
	"mic.remote.speaking_while_muted":   models.LogCategoryMic,
	"mic.switch.failed":                 models.LogCategoryMic,
	"video.camera.failed":               models.LogCategoryVideo,
	"video.effect.failed":               models.LogCategoryVideo,
	"video.effect.slow":                 models.LogCategoryVideo,
	"video.layout.failed":               models.LogCategoryVideo,
	"video.renderer.unavailable":        models.LogCategoryVideo,
	"video.renderer.no_frames":          models.LogCategoryVideo,
	"screen_share.layout.failed":        models.LogCategoryScreenShare,
	"screen_share.renderer.unavailable": models.LogCategoryScreenShare,
	"screen_share.renderer.no_frames":   models.LogCategoryScreenShare,
	"pip.start.failed":                  models.LogCategoryPiP,
	"pip.start.denied":                  models.LogCategoryPiP,
	"pip.configure.failed":              models.LogCategoryPiP,
	"pip.renderer.unavailable":          models.LogCategoryPiP,
	"soundboard.request.failed":         models.LogCategorySoundboard,
	"soundboard.download.failed":        models.LogCategorySoundboard,
	"soundboard.decode.failed":          models.LogCategorySoundboard,
	"soundboard.context.failed":         models.LogCategorySoundboard,
	"soundboard.playback.failed":        models.LogCategorySoundboard,
	"soundboard.playback.blocked":       models.LogCategorySoundboard,
	"soundboard.playback.timeout":       models.LogCategorySoundboard,
}
var deviceModelFormat = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9,._ +()-]{0,47}$`)

func (s *ClientErrorService) recordMedia(report ClientErrorReport, userID *string) {
	category, ok := mediaEvents[report.Event]
	if !ok || userID == nil || *userID == "" {
		return
	}
	r := sanitizeClientError(ClientErrorReport{Kind: "error", Platform: report.Platform, AppVersion: report.AppVersion})
	parts := strings.Split(report.Event, ".")
	r.Event = report.Event
	r.Message = report.Event
	meta := map[string]string{"source": "client", "operation": parts[1], "outcome": parts[2], "platform": r.Platform, "app_version": r.AppVersion}
	if report.Scope == "dm" || report.Scope == "channel" {
		meta["scope"] = report.Scope
	}
	if report.Code != 0 && report.Code >= -2147483648 && report.Code <= 2147483647 {
		meta["code"] = strconv.Itoa(report.Code)
	}
	if deviceModelFormat.MatchString(report.DeviceModel) && !hexIDPattern.MatchString(report.DeviceModel) {
		meta["device_model"] = report.DeviceModel
	}
	if appVersionFormat.MatchString(report.OSVersion) {
		meta["os_version"] = report.OSVersion
	}
	if appVersionFormat.MatchString(report.AppBuild) {
		meta["app_build"] = report.AppBuild
	}
	if report.OccurredAt > 0 {
		at := time.UnixMilli(report.OccurredAt)
		if age := s.now().Sub(at); age >= -5*time.Minute && age <= 24*time.Hour {
			meta["occurred_at"] = at.UTC().Format(time.RFC3339)
		}
	}
	key := strings.Join([]string{"media", *userID, meta["device_model"], meta["app_build"], meta["scope"], meta["code"], ""}, "\x00")
	// Each incoming decision belongs to a different call even on the same phone.
	if strings.HasPrefix(report.Event, "callkit.incoming.") {
		key += meta["occurred_at"] + "\x00"
	}
	if !s.admit(r, key) {
		return
	}
	level := models.LogLevelError
	if report.Event == "mic.remote.speaking_while_muted" || report.Event == "callkit.token.invalidated" {
		level = models.LogLevelWarn
	}
	s.logger.Log(level, category, userID, nil, r.Message, meta)
}
