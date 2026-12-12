package services

import (
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
)

// moveKeyInfo binds a user's move key to that user and to this one use.
const moveKeyInfo = "mqvi.voice.move.key.v1:"

// moveKeyFor is userID's key for authenticating move hand-overs: HKDF-SHA256 of the server's secret,
// so it survives restarts and needs no storage. Only that user is given it (in their voice token).
// The engines trusted a hand-over for having no sender participant, and the iOS SDK reports none for
// a member it does not know yet either; a member cannot compute another user's key.
func moveKeyFor(secret []byte, userID string) ([]byte, error) {
	key, err := hkdf.Key(sha256.New, secret, nil, moveKeyInfo+userID, 32)
	if err != nil {
		return nil, fmt.Errorf("derive move key: %w", err)
	}
	return key, nil
}

// signMove is the hex HMAC-SHA256 of the hand-over's bytes under the moved user's key.
// VoiceMove.kt and NativeVoicePlugin.swift verify it before reading anything in it.
func signMove(key, move []byte) string {
	mac := hmac.New(sha256.New, key)
	mac.Write(move)
	return hex.EncodeToString(mac.Sum(nil))
}
