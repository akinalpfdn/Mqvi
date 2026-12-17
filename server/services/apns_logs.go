package services

import (
	"context"
	"errors"
	"strconv"
	"sync"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/apns"
)

// Bound ordinary notification traffic independently of call diagnostics and failures.
type apnsLogs struct {
	logger                    ClientErrorLogger
	production                bool
	mu                        sync.Mutex
	calls, messages, failures window
}

func (s *pushService) pruneAPNs(ctx context.Context, user, kind string, dead []string) {
	if len(dead) == 0 {
		return
	}
	if err := s.tokenRepo.DeleteTokens(ctx, dead); err != nil {
		s.apnsLogs.write(user, kind, models.LogLevelError, "prune_failed", "storage_error", 0)
		return
	}
	s.apnsLogs.write(user, kind, models.LogLevelInfo, "pruned", "invalid_token", 0)
}

func (s *pushService) apnsAvailable(user, kind string) bool {
	if s.apnsUp() {
		return true
	}
	reason := "circuit_open"
	if !s.apns.Enabled() {
		reason = "disabled"
	}
	s.apnsLogs.skip(user, kind, reason)
	return false
}

func (a *apnsLogs) skip(user, kind, reason string) {
	level := models.LogLevelWarn
	if reason == reasonDND || reason == reasonCancelledFirst || reason == "expired_or_cancelled" {
		level = models.LogLevelInfo
	}
	a.write(user, kind, level, "skipped", reason, 0)
}

func (a *apnsLogs) result(user, kind string, err error) {
	status := apns.StatusCode(err)
	if err == nil {
		a.write(user, kind, models.LogLevelInfo, "accepted", "", status)
		return
	}
	outcome, level := "failed", models.LogLevelError
	if status != 0 || errors.Is(err, apns.ErrTokenUnregistered) {
		outcome = "rejected"
	}
	if errors.Is(err, apns.ErrTokenUnregistered) {
		level = models.LogLevelWarn
	}
	a.write(user, kind, level, outcome, apns.FailureReason(err), status)
}

func (a *apnsLogs) write(user, kind string, level models.LogLevel, outcome, reason string, status int) {
	if a.logger == nil {
		return
	}
	budget := &a.failures
	if level == models.LogLevelInfo {
		budget = &a.messages
		if kind == "voip" || kind == "voip_cancel" {
			budget = &a.calls
		}
	}
	a.mu.Lock()
	ok, first := budget.take(time.Now(), time.Minute, 30)
	a.mu.Unlock()
	if !ok {
		if first {
			a.logger.Log(models.LogLevelWarn, models.LogCategoryAPNs, nil, nil, "APNs log limit reached for this minute", map[string]string{"push_type": kind, "outcome": "rate_limited"})
		}
		return
	}
	env := "sandbox"
	if a.production {
		env = "production"
	}
	metadata := map[string]string{"environment": env, "push_type": kind, "outcome": outcome}
	if status != 0 {
		metadata["http_status"] = strconv.Itoa(status)
	}
	message := "APNs " + kind + " " + outcome
	if reason != "" {
		metadata["reason"] = reason
		message += " (" + reason + ")"
	}
	a.logger.Log(level, models.LogCategoryAPNs, &user, nil, message, metadata)
}
