package services

import (
	"context"
	"encoding/hex"
	"testing"
)

// The same vector is checked by VoiceMoveTest.kt and scripts/check-move-seal.sh (NativeVoicePlugin.swift).
const (
	moveKeyVector = "9bff2dc96d5a46be312f50be4060f5bd126f99de76017ec8f84da8a544b568cc"
	moveMACVector = "2de100267728657f1ed20751162d7cd3bdbd4816e2e1d51b2af5f477d84e5f5c"
	moveVector    = `{"seq":7,"channel_id":"ch-b","server_id":"srv1","channel_name":"B","url":"wss://lk","token":"tok"}`
)

func TestMoveKey_MatchesTheEnginesVector(t *testing.T) {
	secret := make([]byte, 32)
	for i := range secret {
		secret[i] = byte(i + 1)
	}

	key, err := moveKeyFor(secret, "user-1")

	if err != nil || hex.EncodeToString(key) != moveKeyVector {
		t.Fatalf("key %x, %v; want %s", key, err, moveKeyVector)
	}
	if got := signMove(key, []byte(moveVector)); got != moveMACVector {
		t.Fatalf("mac %s, want %s", got, moveMACVector)
	}
}

// A member who knows their own key learns nothing about another user's.
func TestMoveKey_IsDifferentForEveryUser(t *testing.T) {
	secret := make([]byte, 32)
	a, errA := moveKeyFor(secret, "user-a")
	b, errB := moveKeyFor(secret, "user-b")
	if errA != nil || errB != nil || hex.EncodeToString(a) == hex.EncodeToString(b) {
		t.Fatalf("keys %x and %x (%v, %v): want two different keys", a, b, errA, errB)
	}
}

// The key reaches the engine only through its own user's voice token.
func TestVoiceToken_CarriesTheUsersOwnMoveKey(t *testing.T) {
	svc := moveSvc(t, newHandoverSFU(t))

	resp, err := svc.GenerateToken(context.Background(), "moved", "moved", "moved", "ch-a")

	if err != nil {
		t.Fatalf("token: %v", err)
	}
	want, err := moveKeyFor(make([]byte, 32), "moved")
	if err != nil || resp.MoveKey != hex.EncodeToString(want) {
		t.Fatalf("move key %q, want the user's own", resp.MoveKey)
	}
}
