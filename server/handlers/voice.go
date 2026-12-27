package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/georegion"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
)

// voiceHandlerService is the narrow subset of services.VoiceService that this
// handler actually uses. Defined here (consumer side) per ISP so tests can
// satisfy it with a tiny stub instead of the full VoiceService surface.
type voiceHandlerService interface {
	RequestVoiceToken(ctx context.Context, userID, username, displayName string, req models.VoiceTokenRequest) (*models.VoiceTokenResponse, error)
	GenerateScreenShareToken(ctx context.Context, userID, username, displayName, channelID string) (*models.VoiceTokenResponse, error)
	RecordScreenShareFallback(userID, channelID, engine, reason, detail string)
	RecordScreenShareStop(userID, channelID, engine, reason, detail string, aliveMs int64)
	RecordNoiseReductionFailure(userID, channelID, engine, reason, detail string)
	RecordMicHealth(userID string, report models.MicHealthReport)
	VisibleVoiceStates(ctx context.Context, userID string, serverIDs []string) ([]models.VoiceState, map[string]int64)
}

type VoiceHandler struct {
	voiceService      voiceHandlerService
	urlSigner         services.FileURLSigner
	screenShareRL     *ratelimit.MessageRateLimiter
	screenShareStopRL *ratelimit.MessageRateLimiter
	noiseReductionRL  *ratelimit.MessageRateLimiter
	micHealthRL       *ratelimit.MessageRateLimiter
}

func NewVoiceHandler(
	voiceService services.VoiceService,
	urlSigner services.FileURLSigner,
	screenShareRL *ratelimit.MessageRateLimiter,
	screenShareStopRL *ratelimit.MessageRateLimiter,
	noiseReductionRL *ratelimit.MessageRateLimiter,
	micHealthRL *ratelimit.MessageRateLimiter,
) *VoiceHandler {
	return &VoiceHandler{
		voiceService:      voiceService,
		urlSigner:         urlSigner,
		screenShareRL:     screenShareRL,
		screenShareStopRL: screenShareStopRL,
		noiseReductionRL:  noiseReductionRL,
		micHealthRL:       micHealthRL,
	}
}

// Token handles POST /api/servers/{serverId}/voice/token
// Generates a LiveKit JWT for the server's LiveKit instance.
func (h *VoiceHandler) Token(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}

	var req models.VoiceTokenRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if req.ChannelID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "channel_id is required")
		return
	}

	if (req.InstanceID == "") != (req.JoinID == "") || len(req.JoinID) > models.MaxInstanceIDLength ||
		len(req.InstanceID) > models.MaxInstanceIDLength || (req.Preflight && req.JoinID != "") {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid voice recovery")
		return
	}
	var displayName string
	if user.DisplayName != nil {
		displayName = *user.DisplayName
	}
	// Where the caller is, read from Cloudflare's edge rather than from anything the client sends:
	// the first person into a channel picks the instance for everyone in it, so a forgeable signal
	// would let one person place the call badly for the rest. Only unforgeable while the server
	// accepts Cloudflare's connections alone (deploy/cloudflare-origin-pulls.md).
	ctx := context.WithValue(r.Context(), ctxkeys.ClientRegion, georegion.FromRequest(r))

	resp, err := h.voiceService.RequestVoiceToken(ctx, user.ID, user.Username, displayName, req)
	if err != nil {
		pkg.Error(w, err)
		return
	}

	pkg.JSON(w, http.StatusOK, resp)
}

// ScreenShareToken handles POST /api/servers/{serverId}/voice/screen-token
// Generates a LiveKit JWT for iOS native screen share (separate identity).
func (h *VoiceHandler) ScreenShareToken(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}

	// Rate-limit before calling the service.
	// Every outcome here costs something: a success mints a 4-hour JWT and may create the room's
	// E2EE passphrase, and a refusal writes an app_logs row. Limiting only the successes would
	// leave a member able to fill the screen_share log with refusals at request rate.
	//
	// Deliberately generous. The failure this logging exists to diagnose makes people retry, and a
	// tight bound would lock out exactly the users already suffering from it.
	if h.screenShareRL != nil && !h.screenShareRL.Allow(user.ID) {
		retryAfter := h.screenShareRL.CooldownSeconds(user.ID)
		w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many screen share requests")
		return
	}

	var req models.VoiceTokenRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if req.ChannelID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "channel_id is required")
		return
	}

	var displayName string
	if user.DisplayName != nil {
		displayName = *user.DisplayName
	}
	resp, err := h.voiceService.GenerateScreenShareToken(r.Context(), user.ID, user.Username, displayName, req.ChannelID)
	if err != nil {
		pkg.Error(w, err)
		return
	}

	pkg.JSON(w, http.StatusOK, resp)
}

// truncateRunes caps a string at n runes, never splitting one.
func truncateRunes(s string, n int) string {
	if len(s) <= n {
		return s // n bytes is an upper bound on n runes, so this is the common fast path
	}
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}

// ScreenShareStop handles POST /api/servers/{serverId}/voice/screen-share-stopped
//
// The client reporting that a share, on any engine, ended without the stop button. Same guards as
// the fallback report, but its own bucket: a share that keeps dying costs a token and a stop report
// per attempt, and spending the token bucket on the reports would lock exactly those users out of
// sharing — the ones the token bucket is generous for.
func (h *VoiceHandler) ScreenShareStop(w http.ResponseWriter, r *http.Request) {
	userID, req, ok := readShareStop(w, r, h.screenShareStopRL)
	if !ok {
		return
	}
	if len(req.ChannelID) > models.ScreenShareChannelIDMax {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "channel_id too long")
		return
	}
	h.voiceService.RecordScreenShareStop(userID, req.ChannelID, req.Engine, req.Reason, req.Detail, req.AliveMs)
	w.WriteHeader(http.StatusNoContent)
}

// readShareStop admits and bounds a stop report, from a channel or a call. It has answered the
// request when it returns false.
func readShareStop(w http.ResponseWriter, r *http.Request, limiter *ratelimit.MessageRateLimiter) (string, models.ScreenShareStopRequest, bool) {
	var req models.ScreenShareStopRequest
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return "", req, false
	}
	if limiter != nil && !limiter.Allow(user.ID) {
		w.Header().Set("Retry-After", strconv.Itoa(limiter.CooldownSeconds(user.ID)))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many screen share reports")
		return "", req, false
	}

	r.Body = http.MaxBytesReader(w, r.Body, models.VoiceReportBodyMax)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return "", req, false
	}
	if !models.ScreenShareStopReasons[req.Reason] {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "unknown reason")
		return "", req, false
	}
	if req.Engine == "" {
		req.Engine = "browser"
	}
	if !models.ScreenShareStopEngines[req.Engine] {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "unknown engine")
		return "", req, false
	}
	req.AliveMs = max(req.AliveMs, 0)
	req.Detail = truncateRunes(req.Detail, models.ScreenShareFallbackDetailMax)
	return user.ID, req, true
}

// ScreenShareFallback handles POST /api/servers/{serverId}/voice/screen-share-fallback
//
// The client reporting that the native helper could not start — "Smooth Video", or "Sharp Video"
// on an HDR display — and it used the browser's "Sharp Video" instead.
// Every step that can fail there runs on the user's machine — the helper is missing, the GPU has
// no encoder, the capture target vanished — so without this the operator cannot see it at all,
// and the user cannot be asked to fetch a log.
func (h *VoiceHandler) ScreenShareFallback(w http.ResponseWriter, r *http.Request) {
	userID, req, ok := readShareFallback(w, r, h.screenShareRL)
	if !ok {
		return
	}
	// The channel id has a known shape, so an oversized one is not our client — refuse it rather
	// than trim it into something that looks like a real id.
	if len(req.ChannelID) > models.ScreenShareChannelIDMax {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "channel_id too long")
		return
	}
	h.voiceService.RecordScreenShareFallback(userID, req.ChannelID, req.Engine, req.Reason, req.Detail)
	w.WriteHeader(http.StatusNoContent)
}

// readShareFallback admits and bounds a fallback report, from a channel or a call. It has answered
// the request when it returns false.
//
// The limiter is the screen-token one on purpose: one attempt costs one token and, if it fails, one
// fallback report. Its own bucket would let a member write twice as many log rows as they can make
// attempts.
func readShareFallback(w http.ResponseWriter, r *http.Request, limiter *ratelimit.MessageRateLimiter) (string, models.ScreenShareFallbackRequest, bool) {
	var req models.ScreenShareFallbackRequest
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return "", req, false
	}
	if limiter != nil && !limiter.Allow(user.ID) {
		w.Header().Set("Retry-After", strconv.Itoa(limiter.CooldownSeconds(user.ID)))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many screen share requests")
		return "", req, false
	}

	r.Body = http.MaxBytesReader(w, r.Body, models.VoiceReportBodyMax)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return "", req, false
	}
	// Closed set for the reason: an unvalidated one would let any member write arbitrary content
	// into the operator's log and make the category unscannable by cause.
	if !models.ScreenShareFallbackReasons[req.Reason] {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "unknown reason")
		return "", req, false
	}
	if req.Engine == "" {
		req.Engine = "smooth"
	}
	if !models.ScreenShareFallbackEngines[req.Engine] {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "unknown engine")
		return "", req, false
	}
	// Detail carries the helper's own error, so it has no known shape and is bounded by length. Cut on
	// a rune boundary: a Windows path can hold non-ASCII, and a split rune becomes a replacement
	// character in json.
	req.Detail = truncateRunes(req.Detail, models.ScreenShareFallbackDetailMax)
	return user.ID, req, true
}

// NoiseReductionFailure handles POST /api/servers/{serverId}/voice/noise-reduction-failure
//
// The client reporting that the mic denoiser would not attach. Everything that can fail there is on
// the user's machine — the audio hardware runs at a rate the model cannot, a worklet will not load
// — and the failure is silent by nature: the person simply sounds noisy and assumes the feature is
// poor. Nothing on the server would ever hear about it.
func (h *VoiceHandler) NoiseReductionFailure(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}

	// Its own bucket, unlike the screen-share report which shares the token bucket it follows.
	// This one follows no minted credential, and it fires from a processor swap — cheap to trigger
	// by toggling a setting, so it must not be able to spend another feature's budget. Tight
	// because a client with a real problem reports once per attach, not in a loop.
	if h.noiseReductionRL != nil && !h.noiseReductionRL.Allow(user.ID) {
		retryAfter := h.noiseReductionRL.CooldownSeconds(user.ID)
		w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many noise reduction reports")
		return
	}

	var req models.NoiseReductionFailureRequest
	r.Body = http.MaxBytesReader(w, r.Body, models.VoiceReportBodyMax)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}

	// Closed sets for both codes, same reasoning as the screen-share report: they land in the
	// operator's log, and an unvalidated string is a member writing arbitrary content into it.
	if !models.NoiseReductionEngines[req.Engine] {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "unknown engine")
		return
	}
	if !models.NoiseReductionFailureReasons[req.Reason] {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "unknown reason")
		return
	}
	if len(req.ChannelID) > models.ScreenShareChannelIDMax {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "channel_id too long")
		return
	}
	// Same rune-boundary truncation as the screen-share detail, and for the same reason: this is a
	// free-form error string with no known shape, and nothing else caps the JSON body.
	detail := truncateRunes(req.Detail, models.ScreenShareFallbackDetailMax)

	h.voiceService.RecordNoiseReductionFailure(user.ID, req.ChannelID, req.Engine, req.Reason, detail)
	w.WriteHeader(http.StatusNoContent)
}

// MicHealth handles POST /api/servers/{serverId}/voice/mic-health
//
// The client reporting that its microphone should be sending and is not, and later how that ended.
// A dead mic is invisible to the server: the SFU sees a published track, the voice state says
// unmuted, and the person simply cannot be heard. Only the client can see why.
func (h *VoiceHandler) MicHealth(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}

	// Its own bucket. An honest client sends at most two rows per episode and episodes are rare;
	// this only stops a loop from flooding the log.
	if h.micHealthRL != nil && !h.micHealthRL.Allow(user.ID) {
		retryAfter := h.micHealthRL.CooldownSeconds(user.ID)
		w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many mic health reports")
		return
	}

	var req models.MicHealthReport
	r.Body = http.MaxBytesReader(w, r.Body, models.VoiceReportBodyMax)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if msg := validateMicHealth(&req); msg != "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, msg)
		return
	}

	h.voiceService.RecordMicHealth(user.ID, req)
	w.WriteHeader(http.StatusNoContent)
}

// validateMicHealth checks every member-controlled field against a closed set or a bound, and
// normalises the numbers. Everything here lands in the operator's log; a free string would let a
// member write arbitrary content into it and would make the category unscannable by cause.
// Returns the refusal message, or "" when the report is acceptable.
func validateMicHealth(r *models.MicHealthReport) string {
	if !models.MicHealthEvents[r.Event] {
		return "unknown event"
	}
	if !models.MicFaults[r.Fault] {
		return "unknown fault"
	}
	if !models.MicIntents[r.Intent] {
		return "unknown intent"
	}
	if !models.MicPlatforms[r.Platform] {
		return "unknown platform"
	}
	if !models.MicProcessors[r.Processor] {
		return "unknown processor"
	}
	if len(r.ChannelID) > models.ScreenShareChannelIDMax {
		return "channel_id too long"
	}
	if len(r.Faults) > len(models.MicFaults) {
		return "too many faults"
	}
	for _, f := range r.Faults {
		if !models.MicFaults[f] {
			return "unknown fault"
		}
	}
	if len(r.Trail) > models.MicTrailMax {
		return "trail too long"
	}
	for i := range r.Trail {
		if !models.MicTrailEvents[r.Trail[i].Event] {
			return "unknown trail event"
		}
		r.Trail[i].AgoMs = clampMs(r.Trail[i].AgoMs)
	}
	if !validAppVersion(r.AppVersion) {
		return "invalid app_version"
	}
	r.DurationMs = clampMs(r.DurationMs)
	if r.SinceReconnectMs < 0 {
		r.SinceReconnectMs = -1
	} else {
		r.SinceReconnectMs = clampMs(r.SinceReconnectMs)
	}
	// The SDK's own error text: no known shape, so bounded by length on a rune boundary.
	r.Detail = truncateRunes(r.Detail, models.ScreenShareFallbackDetailMax)
	return ""
}

// clampMs keeps a client-reported duration within [0, 1 day].
func clampMs(ms int64) int64 {
	const day = 24 * 60 * 60 * 1000
	if ms < 0 {
		return 0
	}
	if ms > day {
		return day
	}
	return ms
}

// validAppVersion accepts what a build version looks like ("2.28.2", "2.28.2-beta.1") and nothing else.
func validAppVersion(v string) bool {
	if len(v) > models.MicAppVersionMax {
		return false
	}
	for _, c := range v {
		ok := (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '.' || c == '-' || c == '+'
		if !ok {
			return false
		}
	}
	return true
}

// VoiceStates handles GET /api/servers/{serverId}/voice/states
// Returns the voice states of the requested server that the caller may see: the channels they can
// view and the one they are in. Avatar URLs are stored unsigned in voice state (long-lived) and
// signed at egress so each consumer gets a fresh signature.
func (h *VoiceHandler) VoiceStates(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}
	serverID := r.PathValue("serverId")
	if serverID == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "serverId is required")
		return
	}
	visible, _ := h.voiceService.VisibleVoiceStates(r.Context(), user.ID, []string{serverID})
	out := make([]models.VoiceState, 0, len(visible))
	for _, st := range visible {
		st.AvatarURL = h.urlSigner.SignURL(st.AvatarURL)
		out = append(out, st)
	}
	pkg.JSON(w, http.StatusOK, out)
}
