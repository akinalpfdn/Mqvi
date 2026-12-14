package services

import (
	"context"
	"encoding/hex"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
)

func TestSessionProof(t *testing.T) {
	const sid = "0123456789abcdef"
	const base = "https://live.example"
	digest := hashToken(sid + "." + strings.Repeat("a", 64))
	row := models.Session{ID: sid, TokenHash: &digest, ExpiresAt: time.Now().Add(time.Hour)}
	repo := &testutil.MockSessionRepo{GetByIDFn: func(_ context.Context, id string) (*models.Session, error) {
		if id != sid {
			return nil, pkg.ErrNotFound
		}
		return &row, nil
	}}
	// Shared independently computed vector with the TypeScript client.
	challenge := SessionChallenge{SessionID: sid, Nonce: strings.Repeat("01", 32), Proof: "7113a54c3a83f115610c5cce1835633dd161aafe1433f5af17d7d6dceea5c490"}
	const expected = "9c0bc9b99db495c715117586f1640526cab3e86c43f7b74f5828ef46e1c98f9a"
	check := func(url string, c SessionChallenge, want string) {
		t.Helper()
		got, err := NewSessionProof(repo, url).Answer(t.Context(), c)
		if err != nil || got != want {
			t.Fatalf("unexpected proof result for %s: %v", url, err)
		}
	}
	check(base+"/", challenge, expected)
	check(base+"/test", challenge, "")
	check("https://other.example", challenge, "")
	for _, url := range []string{"", "http://live.example", "https://user@live.example"} {
		if _, err := NewSessionProof(repo, url).Answer(t.Context(), challenge); !errors.Is(err, pkg.ErrNotFound) {
			t.Fatal("unsafe URL enabled")
		}
	}
	altered := challenge
	altered.Nonce = strings.Repeat("02", 32)
	check(base, altered, "")
	altered = challenge
	altered.SessionID = "0123456789abcdee"
	check(base, altered, "")
	altered = challenge
	altered.Proof = expected
	check(base, altered, "")
	row.PrevTokenHash, row.TokenHash = row.TokenHash, nil
	check(base, challenge, expected)
	row.ExpiresAt = time.Now().Add(-time.Minute)
	check(base, challenge, "")
}

// Exercise both persisted formats with a second device and a lost first refresh response.
func TestSessionProofPreservesExistingDevices(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		h := newSessionHarness(t)
		other := h.signIn()
		svc := NewSessionProof(repository.NewSQLiteSessionRepo(h.db), "https://live.example")
		c := SessionChallenge{Nonce: strings.Repeat("01", 32)}
		var token string
		if legacy {
			token = strings.Repeat("b", 64)
			c.UserID = h.uid
			if _, err := h.db.Exec("INSERT INTO sessions (id,user_id,legacy_token,expires_at) VALUES ('fedcba9876543210',?,?,?)", h.uid, token, time.Now().UTC().Add(time.Hour)); err != nil {
				t.Fatal(err)
			}
		} else {
			token = h.signIn().RefreshToken
			c.SessionID, _ = sessionIDOf(token)
		}
		key, _ := hex.DecodeString(hashToken(token))
		message := strings.Join([]string{"mqvi-session-v1", "https://live.example", c.SessionID, c.UserID, c.Nonce}, "\n")
		c.Proof = hex.EncodeToString(sessionMAC(key, "client", message))
		var successor string
		for range 2 {
			if got, err := svc.Answer(t.Context(), c); err != nil || got != hex.EncodeToString(sessionMAC(key, "server", message)) {
				t.Fatal("proof failed")
			}
			next := h.mustRefresh(token)
			if successor != "" && successor != next.RefreshToken {
				t.Fatal("lost response created a different successor")
			}
			successor = next.RefreshToken
		}
		h.mustRefresh(other.RefreshToken)
		if h.sessionCount() != 2 {
			t.Fatal("upgrade changed the device count")
		}
	}
}
