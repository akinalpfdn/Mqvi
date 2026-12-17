package apns

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
)

// Keep the HTTP status without retaining Apple's body, the device URL or the payload.
type rejectionError struct {
	kind, reason string
	status       int
}

func (e *rejectionError) Error() string {
	return fmt.Sprintf("apns: %s failed: status %d: %s", e.kind, e.status, e.reason)
}
func (e *rejectionError) Is(target error) bool {
	return target == ErrTokenUnregistered && (e.status == http.StatusGone || e.reason == "BadDeviceToken")
}

func rejection(kind string, status int, body []byte) error {
	var result struct{ Reason string }
	if json.Unmarshal(body, &result) != nil {
		result.Reason = ""
	}
	switch result.Reason {
	case "BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic", "BadTopic", "TopicDisallowed", "MissingTopic",
		"BadCertificate", "BadCertificateEnvironment", "ExpiredProviderToken", "InvalidProviderToken", "MissingProviderToken",
		"BadEnvironmentKeyIdInToken", "UnrelatedKeyIdInToken",
		"Forbidden", "TooManyProviderTokenUpdates", "TooManyRequests", "BadCollapseId", "BadExpirationDate", "BadMessageId",
		"BadPriority", "BadPushType", "DuplicateHeaders", "IdleTimeout", "MissingDeviceToken", "PayloadEmpty", "PayloadTooLarge",
		"BadPath", "MethodNotAllowed", "InternalServerError", "ServiceUnavailable", "Shutdown", "InvalidPushType":
	default:
		result.Reason = "unknown_rejection"
	}
	return &rejectionError{kind, result.Reason, status}
}

// FailureReason never formats a transport error (it can include the full token).
func FailureReason(err error) string {
	var rejected *rejectionError
	switch {
	case errors.As(err, &rejected):
		return rejected.reason
	case errors.Is(err, ErrTokenUnregistered):
		return "Unregistered"
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	case errors.Is(err, context.Canceled):
		return "cancelled"
	default:
		return "send_failed"
	}
}
func StatusCode(err error) int {
	if err == nil {
		return http.StatusOK
	}
	var rejected *rejectionError
	if errors.As(err, &rejected) {
		return rejected.status
	}
	return 0
}
