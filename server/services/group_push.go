package services

import (
	"context"
	"log"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/i18n"
	"github.com/akinalp/mqvi/pkg/push"
)

// A push can arrive after removal. Never put group names, senders or message
// content on that transport. Opening it requires a fresh authorized fetch.
func (s *pushService) NotifyGroup(user, group, membership string, eligible func(context.Context) (bool, error)) {
	if !s.configured() {
		return
	}
	deliver := func() {
		s.dispatch(user, "group_dm", true, func(ctx context.Context) {
			lang, paused := s.recipientPush(ctx, user)
			if paused {
				return
			}
			tokens, err := s.tokenRepo.ListByUser(ctx, user)
			if err != nil {
				s.failed.Add(1)
				log.Printf("[push] group token lookup: %v", err)
				return
			}
			var supported []models.PushToken
			for _, t := range tokens {
				if t.GroupDMs && t.TokenType != models.PushTokenTypeAPNsVoIP {
					supported = append(supported, t)
				}
			}
			if len(supported) == 0 {
				return
			}
			allow := func() bool {
				ok, err := eligible(ctx)
				if err != nil {
					s.failed.Add(1)
					log.Printf("[push] group membership check: %v", err)
				}
				return err == nil && ok
			}
			body := i18n.NewLocalizer(lang).T("push.newMessage")
			data := map[string]string{"type": "group_dm", "group_id": group, "membership_id": membership}
			tag := "group-" + group
			if s.fcmUp() && allow() {
				s.notifyTokens(ctx, user, push.Notification{Title: "Mqvi", Body: body, Category: push.CategoryMessage, Data: data, Tag: tag}, supported)
			}
			if s.apnsUp() && allow() {
				s.alertTokens(ctx, user, tag, "Mqvi", body, data, supported)
			}
		})
	}
	if s.dmDelay > 0 && s.presence != nil && s.presence.IsOnline(user) && s.pending.Load() < maxPendingDMPushes {
		s.pending.Add(1)
		time.AfterFunc(s.dmDelay, func() { defer s.pending.Add(-1); deliver() })
		return
	}
	deliver()
}
