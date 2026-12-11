package services

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"testing"
)

// The move hand-over travels through the SFU, and the SFU must not learn a room's E2EE passphrase
// (the desktop's Smooth Video shares are encrypted with it). The target's passphrase is sealed with
// the old room's, which only the moved user's engine holds.

// sealVector is shared with VoiceMoveTest.kt and the iOS check: the engines must open what this
// server seals. Inputs: old "old-room-passphrase", target "target-room-passphrase", channel "ch-b",
// nonce 01..0c.
const sealVector = "0102030405060708090a0b0cf5d2c45e2b8c68f9957ff4750c64b47c63a67cb0c3e749e60d38930efb1d3f62dfb989569ec8"

func openMovePassphrase(t *testing.T, oldPassphrase, sealedHex, channelID string) (string, error) {
	t.Helper()
	sealed, err := hex.DecodeString(sealedHex)
	if err != nil {
		return "", err
	}
	key, err := hkdf.Key(sha256.New, []byte(oldPassphrase), nil, moveSealInfo, 32)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	plain, err := gcm.Open(nil, sealed[:12], sealed[12:], []byte(channelID))
	return string(plain), err
}

func TestSealMovePassphrase_MatchesTheVectorTheEnginesOpen(t *testing.T) {
	nonce := bytes.NewReader([]byte{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12})

	sealed, err := sealMovePassphrase("old-room-passphrase", "target-room-passphrase", "ch-b", nonce)
	if err != nil {
		t.Fatalf("seal: %v", err)
	}

	if sealed != sealVector {
		t.Fatalf("sealed %s, want the shared vector", sealed)
	}
}

func TestSealMovePassphrase_OpensOnlyWithTheOldPassphraseAndChannel(t *testing.T) {
	sealed, err := sealMovePassphrase("old", "target", "ch-b", rand.Reader)
	if err != nil {
		t.Fatalf("seal: %v", err)
	}

	if got, err := openMovePassphrase(t, "old", sealed, "ch-b"); err != nil || got != "target" {
		t.Fatalf("open = %q, %v", got, err)
	}
	if _, err := openMovePassphrase(t, "other", sealed, "ch-b"); err == nil {
		t.Fatal("opened with another room's passphrase")
	}
	if _, err := openMovePassphrase(t, "old", sealed, "ch-c"); err == nil {
		t.Fatal("opened for another channel")
	}
}

func TestMoveHandover_NeverSendsThePassphraseInPlainText(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu)
	// The moved user's token for A is what gave A its passphrase, as in a real join.
	if _, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", "ch-a"); err != nil {
		t.Fatalf("token for A: %v", err)
	}
	svc.mu.RLock()
	oldPassphrase := svc.roomPassphrases[fixedRoomName("srv1", "ch-a")]
	svc.mu.RUnlock()

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })

	sent, _ := sfu.snapshot()
	svc.mu.RLock()
	targetPassphrase := svc.roomPassphrases[fixedRoomName("srv1", "ch-b")]
	svc.mu.RUnlock()
	if targetPassphrase == "" || strings.Contains(string(sent[0].Data), targetPassphrase) {
		t.Fatalf("the target's passphrase (%q) is readable in the message", targetPassphrase)
	}
	msg := decodeHandover(t, sent[0])
	if msg.V != moveHandoverVersion {
		t.Fatalf("version %d", msg.V)
	}
	if got, err := openMovePassphrase(t, oldPassphrase, msg.E2EESealed, "ch-b"); err != nil || got != targetPassphrase {
		t.Fatalf("opened %q, %v: want the target's passphrase", got, err)
	}
}

func TestMoveHandover_SendsNoPassphraseWithoutASourceOneToSealItWith(t *testing.T) {
	sfu := newHandoverSFU(t)
	svc := moveSvc(t, sfu) // no token was ever issued for A: it has no passphrase

	if err := svc.MoveUser(context.Background(), "mover", "moved", "ch-b"); err != nil {
		t.Fatalf("move: %v", err)
	}
	waitFor(t, "the hand-over", func() bool { sent, _ := sfu.snapshot(); return len(sent) == 1 })

	sent, _ := sfu.snapshot()
	svc.mu.RLock()
	targetPassphrase := svc.roomPassphrases[fixedRoomName("srv1", "ch-b")]
	svc.mu.RUnlock()
	if msg := decodeHandover(t, sent[0]); msg.E2EESealed != "" || strings.Contains(string(sent[0].Data), targetPassphrase) {
		t.Fatalf("message %s carries a passphrase", sent[0].Data)
	}
}
