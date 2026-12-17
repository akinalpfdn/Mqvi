package apns

import (
	"errors"
	"strings"
	"testing"
)

func TestRejection(t *testing.T) {
	for _, tt := range []struct {
		status       int
		body, reason string
		dead         bool
	}{
		{400, `{"reason":"BadDeviceToken"}`, "BadDeviceToken", true},
		{410, `{"reason":"Unregistered","timestamp":123}`, "Unregistered", true},
		{403, `{"reason":"InvalidProviderToken"}`, "InvalidProviderToken", false},
		{403, `{"reason":"BadEnvironmentKeyIdInToken"}`, "BadEnvironmentKeyIdInToken", false},
		{403, `{"reason":"UnrelatedKeyIdInToken"}`, "UnrelatedKeyIdInToken", false},
		{500, `{"reason":"secret","description":"BadDeviceToken"}`, "unknown_rejection", false},
		{410, "secret", "unknown_rejection", true},
	} {
		err := rejection("voip", tt.status, []byte(tt.body))
		if StatusCode(err) != tt.status || FailureReason(err) != tt.reason || errors.Is(err, ErrTokenUnregistered) != tt.dead || strings.Contains(err.Error(), "secret") {
			t.Errorf("unexpected rejection %v", err)
		}
	}
}
