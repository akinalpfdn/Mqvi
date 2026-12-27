package handlers

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/authcookie"
	"github.com/akinalp/mqvi/pkg/clientip"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/services"
)

type AuthHandler struct {
	authService      services.AuthService
	loginLimiter     *ratelimit.LoginRateLimiter
	registerLimiter  *ratelimit.LoginRateLimiter
	forgotPwdLimiter *ratelimit.LoginRateLimiter
	resetPwdLimiter  *ratelimit.LoginRateLimiter
	urlSigner        services.FileURLSigner
	fileCookieTTL    time.Duration
	credentialRL     *ratelimit.MessageRateLimiter // credential-store failure reports, per user
}

// NewAuthHandler creates a new AuthHandler. All limiters may be nil to disable rate limiting.
func NewAuthHandler(
	authService services.AuthService,
	loginLimiter *ratelimit.LoginRateLimiter,
	registerLimiter *ratelimit.LoginRateLimiter,
	forgotPwdLimiter *ratelimit.LoginRateLimiter,
	resetPwdLimiter *ratelimit.LoginRateLimiter,
	urlSigner services.FileURLSigner,
	fileCookieTTL time.Duration,
	credentialRL *ratelimit.MessageRateLimiter,
) *AuthHandler {
	return &AuthHandler{
		authService:      authService,
		loginLimiter:     loginLimiter,
		registerLimiter:  registerLimiter,
		forgotPwdLimiter: forgotPwdLimiter,
		resetPwdLimiter:  resetPwdLimiter,
		urlSigner:        urlSigner,
		fileCookieTTL:    fileCookieTTL,
		credentialRL:     credentialRL,
	}
}

// CredentialStoreFailure handles POST /api/auth/credential-store-failure.
// The desktop app reports a "remember me" save or read that failed. Without it the only symptom is
// an empty login form, which the user can only describe as "it forgets my password".
func (h *AuthHandler) CredentialStoreFailure(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}
	if h.credentialRL != nil && !h.credentialRL.Allow(user.ID) {
		w.Header().Set("Retry-After", strconv.Itoa(h.credentialRL.CooldownSeconds(user.ID)))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests, "too many credential store reports")
		return
	}

	var req models.CredentialStoreFailureRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if !models.CredentialStoreOperations[req.Operation] || !models.CredentialStoreFailureReasons[req.Reason] ||
		!models.CredentialStorePlatforms[req.Platform] || !models.CredentialStoreBackends[req.Backend] {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "unknown operation, reason, platform or backend")
		return
	}
	req.Detail = truncateRunes(req.Detail, models.CredentialStoreDetailMax)

	h.authService.RecordCredentialStoreFailure(user.ID, &req)
	w.WriteHeader(http.StatusNoContent)
}

// Headers the clients send so the devices screen can tell one session from another.
const (
	clientPlatformHeader = "X-Client-Platform"
	clientDeviceHeader   = "X-Client-Device"
)

// clientInfo is what the request says about the device. Normalised by the service.
func clientInfo(r *http.Request) models.ClientInfo {
	return models.ClientInfo{
		Platform:    r.Header.Get(clientPlatformHeader),
		DeviceLabel: r.Header.Get(clientDeviceHeader),
		IP:          clientip.FromRequest(r),
	}
}

// Register handles POST /api/auth/register
// First registered user automatically becomes Owner.
// IP-based rate limiting prevents registration spam.
func (h *AuthHandler) Register(w http.ResponseWriter, r *http.Request) {
	ip := clientip.LimitKey(r)
	if h.registerLimiter != nil && !h.registerLimiter.Allow(ip) {
		retryAfter := h.registerLimiter.RetryAfterSeconds(ip)
		w.Header().Set("Retry-After", fmt.Sprintf("%d", retryAfter))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests,
			fmt.Sprintf("too many registration attempts, please try again in %s",
				ratelimit.FormatRetryMessage(retryAfter)))
		return
	}

	var req models.CreateUserRequest

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}

	tokens, err := h.authService.Register(r.Context(), &req, clientInfo(r))
	if err != nil {
		pkg.Error(w, err)
		return
	}

	authcookie.Set(w, tokens.FileToken, h.fileCookieTTL)
	h.signTokenURLs(tokens)
	pkg.JSON(w, http.StatusCreated, tokens)
}

// Login handles POST /api/auth/login
// IP-based rate limiting protects against brute-force. Only failed attempts count: a successful
// login takes its own attempt back and leaves earlier failures in place.
func (h *AuthHandler) Login(w http.ResponseWriter, r *http.Request) {
	ip := clientip.LimitKey(r)
	window, ok := h.attemptLogin(w, ip, "too many login attempts, please try again in %s")
	if !ok {
		return
	}

	var req models.LoginRequest

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}

	tokens, err := h.authService.Login(r.Context(), &req, clientInfo(r))
	if err != nil {
		// Soft-deleted account: 403 with structured payload so the frontend can
		// show the recovery UI ("Restore your account?"). Custom envelope:
		//   { success: false, error: "account_deleted", data: { username, ... } }
		var deletedErr *services.AccountDeletedError
		if errors.As(err, &deletedErr) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusForbidden)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": false,
				"error":   "account_deleted",
				"data": map[string]string{
					"username":            deletedErr.Username,
					"deleted_at":          deletedErr.DeletedAt,
					"permanent_delete_at": deletedErr.PermanentDeleteAt,
				},
			})
			return
		}
		pkg.Error(w, err)
		return
	}

	h.refundLogin(ip, window)

	authcookie.Set(w, tokens.FileToken, h.fileCookieTTL)
	h.signTokenURLs(tokens)
	pkg.JSON(w, http.StatusOK, tokens)
}

// attemptLogin counts one password attempt against the IP and writes the 429 when over the limit.
// Login and RestoreAccount share it so one cannot be used to extend the other's budget.
func (h *AuthHandler) attemptLogin(w http.ResponseWriter, ip, tooManyFormat string) (time.Time, bool) {
	if h.loginLimiter == nil {
		return time.Time{}, true
	}
	ok, window := h.loginLimiter.Attempt(ip)
	if !ok {
		retryAfter := h.loginLimiter.RetryAfterSeconds(ip)
		w.Header().Set("Retry-After", fmt.Sprintf("%d", retryAfter))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests,
			fmt.Sprintf(tooManyFormat, ratelimit.FormatRetryMessage(retryAfter)))
		return time.Time{}, false
	}
	return window, true
}

// refundLogin gives a correct password its attempt back.
func (h *AuthHandler) refundLogin(ip string, window time.Time) {
	if h.loginLimiter != nil {
		h.loginLimiter.Refund(ip, window)
	}
}

// Refresh handles POST /api/auth/refresh
func (h *AuthHandler) Refresh(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RefreshToken string `json:"refresh_token"`
	}

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if req.RefreshToken == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "refresh_token is required")
		return
	}

	tokens, err := h.authService.RefreshToken(r.Context(), req.RefreshToken, clientInfo(r))
	if err != nil {
		pkg.Error(w, err)
		return
	}

	authcookie.Set(w, tokens.FileToken, h.fileCookieTTL)
	h.signTokenURLs(tokens)
	pkg.JSON(w, http.StatusOK, tokens)
}

// Logout handles POST /api/auth/logout
func (h *AuthHandler) Logout(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RefreshToken string `json:"refresh_token"`
	}

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if err := h.authService.Logout(r.Context(), req.RefreshToken); err != nil {
		pkg.Error(w, err)
		return
	}

	if h.cookieBelongsTo(r, req.RefreshToken) {
		authcookie.Clear(w)
	}
	pkg.JSON(w, http.StatusOK, map[string]string{"message": "logged out"})
}

// cookieBelongsTo reports whether the request's file cookie was issued to the session the refresh
// token names. A queued sign-out of an old session is sent after the user signed in again; it must
// not take the new session's cookie with it. Anything unverifiable is cleared, as before.
func (h *AuthHandler) cookieBelongsTo(r *http.Request, refreshToken string) bool {
	cookie := authcookie.Read(r)
	sid, _, named := strings.Cut(refreshToken, ".")
	if cookie == "" || !named {
		return true
	}
	claims, err := h.authService.ValidateFileToken(cookie)
	if err != nil || claims.SessionID == "" {
		return true
	}
	return claims.SessionID == sid
}

// Me handles GET /api/users/me (requires auth middleware).
func (h *AuthHandler) Me(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}

	user.AvatarURL = h.urlSigner.SignURLPtr(user.AvatarURL)
	user.WallpaperURL = h.urlSigner.SignURLPtr(user.WallpaperURL)
	pkg.JSON(w, http.StatusOK, models.NewOwnUser(user))
}

// signTokenURLs signs avatar and wallpaper URLs in the token response user.
func (h *AuthHandler) signTokenURLs(tokens *services.AuthTokens) {
	tokens.User.AvatarURL = h.urlSigner.SignURLPtr(tokens.User.AvatarURL)
	tokens.User.WallpaperURL = h.urlSigner.SignURLPtr(tokens.User.WallpaperURL)
}

// ChangePassword handles POST /api/users/me/password
func (h *AuthHandler) ChangePassword(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}

	var req struct {
		CurrentPassword string `json:"current_password"`
		NewPassword     string `json:"new_password"`
	}

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if req.CurrentPassword == "" || req.NewPassword == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "current_password and new_password are required")
		return
	}

	sid, _ := r.Context().Value(ctxkeys.AuthSessionID).(string) // "" for tokens without a sid
	tokens, err := h.authService.ChangePassword(r.Context(), user.ID, sid, req.CurrentPassword, req.NewPassword, clientInfo(r))
	if err != nil {
		pkg.Error(w, err)
		return
	}

	authcookie.Set(w, tokens.FileToken, h.fileCookieTTL)
	h.signTokenURLs(tokens)
	pkg.JSON(w, http.StatusOK, tokens)
}

// ChangeEmail handles PUT /api/users/me/email
// Requires current password. Empty new_email removes the email (sets NULL).
func (h *AuthHandler) ChangeEmail(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}

	var req models.ChangeEmailRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if err := req.Validate(); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, err.Error())
		return
	}

	if err := h.authService.ChangeEmail(r.Context(), user.ID, req.Password, req.NewEmail); err != nil {
		pkg.Error(w, err)
		return
	}

	var emailResult *string
	if req.NewEmail != "" {
		emailResult = &req.NewEmail
	}

	pkg.JSON(w, http.StatusOK, map[string]any{
		"message": "email updated",
		"email":   emailResult,
	})
}

// ForgotPassword handles POST /api/auth/forgot-password
// Returns same success response whether email exists or not (enumeration protection).
// IP-based rate limiting + per-email 90s cooldown.
func (h *AuthHandler) ForgotPassword(w http.ResponseWriter, r *http.Request) {
	ip := clientip.LimitKey(r)
	if h.forgotPwdLimiter != nil && !h.forgotPwdLimiter.Allow(ip) {
		retryAfter := h.forgotPwdLimiter.RetryAfterSeconds(ip)
		w.Header().Set("Retry-After", fmt.Sprintf("%d", retryAfter))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests,
			fmt.Sprintf("too many requests, please try again in %s",
				ratelimit.FormatRetryMessage(retryAfter)))
		return
	}

	var req models.ForgotPasswordRequest

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if err := req.Validate(); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, err.Error())
		return
	}

	cooldown, err := h.authService.ForgotPassword(r.Context(), req.Email)
	if err != nil {
		pkg.Error(w, err)
		return
	}

	if cooldown > 0 {
		pkg.JSON(w, http.StatusOK, map[string]any{
			"message":  "cooldown active",
			"cooldown": cooldown,
		})
		return
	}

	pkg.JSON(w, http.StatusOK, map[string]string{
		"message": "if the email exists, a reset link has been sent",
	})
}

// ResetPassword handles POST /api/auth/reset-password
// Validates token, updates password, deletes token.
// IP-based rate limiting prevents brute-force token guessing.
func (h *AuthHandler) ResetPassword(w http.ResponseWriter, r *http.Request) {
	ip := clientip.LimitKey(r)
	if h.resetPwdLimiter != nil && !h.resetPwdLimiter.Allow(ip) {
		retryAfter := h.resetPwdLimiter.RetryAfterSeconds(ip)
		w.Header().Set("Retry-After", fmt.Sprintf("%d", retryAfter))
		pkg.ErrorWithMessage(w, http.StatusTooManyRequests,
			fmt.Sprintf("too many attempts, please try again in %s",
				ratelimit.FormatRetryMessage(retryAfter)))
		return
	}

	var req models.ResetPasswordRequest

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if err := req.Validate(); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, err.Error())
		return
	}

	username, err := h.authService.ResetPassword(r.Context(), req.Token, req.NewPassword)
	if err != nil {
		pkg.Error(w, err)
		return
	}

	pkg.JSON(w, http.StatusOK, map[string]string{
		"message":  "password has been reset successfully",
		"username": username,
	})
}

// SoftDeleteSelf — DELETE /api/users/me
// Body: { "password": "..." }
// Soft-deletes the current user (recoverable via login). Disconnects sessions/WS.
func (h *AuthHandler) SoftDeleteSelf(w http.ResponseWriter, r *http.Request) {
	user, ok := r.Context().Value(ctxkeys.User).(*models.User)
	if !ok {
		pkg.ErrorWithMessage(w, http.StatusUnauthorized, "user not found in context")
		return
	}

	var req struct {
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Password == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "password is required")
		return
	}

	if err := h.authService.SoftDeleteSelf(r.Context(), user.ID, req.Password); err != nil {
		pkg.Error(w, err)
		return
	}

	pkg.JSON(w, http.StatusOK, map[string]string{"message": "account soft-deleted"})
}

// RestoreAccount — POST /api/auth/restore
// Body: { "username": "...", "password": "..." }
// Restores a soft-deleted account and returns auth tokens.
// Rate-limited identically to /auth/login: an attacker who hits the login
// limiter cannot pivot to /auth/restore for the same brute-force budget.
func (h *AuthHandler) RestoreAccount(w http.ResponseWriter, r *http.Request) {
	ip := clientip.LimitKey(r)
	window, ok := h.attemptLogin(w, ip, "too many attempts, please try again in %s")
	if !ok {
		return
	}

	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Username == "" || req.Password == "" {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "username and password are required")
		return
	}

	tokens, err := h.authService.RestoreAccount(r.Context(), req.Username, req.Password, clientInfo(r))
	if err != nil {
		pkg.Error(w, err)
		return
	}

	h.refundLogin(ip, window)

	authcookie.Set(w, tokens.FileToken, h.fileCookieTTL)
	h.signTokenURLs(tokens)
	pkg.JSON(w, http.StatusOK, tokens)
}
