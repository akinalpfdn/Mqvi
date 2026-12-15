package services

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/url"
	"strings"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
)

// SessionProof verifies an upgrade candidate without accepting a credential or
// issuing tokens. Only the normal refresh flow can resume or rotate a session.
type SessionProof struct {
	sessions repository.SessionRepository
	base     string
}

func NewSessionProof(sessions repository.SessionRepository, appURL string) *SessionProof {
	// Never derive this from Host, forwarding headers or a client-supplied URL.
	// A different installation could relay a challenge to the real server.
	u, err := url.Parse(appURL)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return &SessionProof{}
	}
	return &SessionProof{sessions: sessions, base: strings.TrimSuffix(u.String(), "/")}
}

func (s *SessionProof) Enabled() bool { return s.base != "" }

type SessionChallenge struct {
	SessionID string `json:"sid"`
	UserID    string `json:"user_id"` // only for pre-098 tokens without a session id
	Nonce     string `json:"nonce"`
	Proof     string `json:"proof"`
}

func (s *SessionProof) Answer(ctx context.Context, c SessionChallenge) (string, error) {
	if !s.Enabled() {
		return "", pkg.ErrNotFound
	}
	nonce, err := hex.DecodeString(c.Nonce)
	if err != nil || len(nonce) != 32 {
		return "", nil
	}
	proof, err := hex.DecodeString(c.Proof)
	if err != nil || len(proof) != sha256.Size {
		return "", nil
	}
	if (c.SessionID == "") == (c.UserID == "") {
		return "", nil
	}
	var candidates []models.Session
	if c.SessionID != "" {
		if id, err := hex.DecodeString(c.SessionID); err != nil || len(id) != 8 {
			return "", nil
		}
		session, err := s.sessions.GetByID(ctx, c.SessionID)
		if errors.Is(err, pkg.ErrNotFound) {
			return "", nil
		}
		if err != nil {
			return "", err
		}
		candidates = []models.Session{*session}
	} else {
		if len(c.UserID) > 64 || strings.ContainsAny(c.UserID, "\r\n") {
			return "", nil
		}
		candidates, err = s.sessions.ListByUser(ctx, c.UserID)
		if err != nil {
			return "", err
		}
	}
	message := strings.Join([]string{"mqvi-session-v1", s.base, c.SessionID, c.UserID, c.Nonce}, "\n")
	for _, session := range candidates {
		if !session.ExpiresAt.After(time.Now()) {
			continue
		}
		// A lost refresh response leaves the client with the previous secret.
		hashes := []*string{session.TokenHash, session.PrevTokenHash}
		if session.LegacyToken != nil {
			legacy := hashToken(*session.LegacyToken)
			hashes = append(hashes, &legacy)
		}
		for _, hash := range hashes {
			if hash == nil {
				continue
			}
			key, err := hex.DecodeString(*hash)
			if err != nil || len(key) != sha256.Size {
				continue
			}
			if hmac.Equal(sessionMAC(key, "client", message), proof) {
				return hex.EncodeToString(sessionMAC(key, "server", message)), nil
			}
		}
	}
	return "", nil
}

func sessionMAC(key []byte, role, message string) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(role + "\n" + message))
	return mac.Sum(nil)
}
