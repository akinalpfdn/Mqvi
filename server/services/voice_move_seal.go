package services

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
)

// moveSealInfo binds the key derived from a room passphrase to this one use.
const moveSealInfo = "mqvi.voice.move.v2"

// sealMovePassphrase encrypts the target room's passphrase for the move hand-over, which travels
// through the SFU: the key is derived from the old room's passphrase, which the moved user's engine
// holds and the SFU never sees. HKDF-SHA256 (empty salt) → AES-256-GCM, the target channel id as
// associated data; hex of nonce ‖ ciphertext ‖ tag. VoiceMove.kt and NativeVoicePlugin.swift open it.
func sealMovePassphrase(oldPassphrase, passphrase, channelID string, random io.Reader) (string, error) {
	key, err := hkdf.Key(sha256.New, []byte(oldPassphrase), nil, moveSealInfo, 32)
	if err != nil {
		return "", fmt.Errorf("derive key: %w", err)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", fmt.Errorf("cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", fmt.Errorf("gcm: %w", err)
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(random, nonce); err != nil {
		return "", fmt.Errorf("nonce: %w", err)
	}
	sealed := gcm.Seal(nonce, nonce, []byte(passphrase), []byte(channelID))
	return hex.EncodeToString(sealed), nil
}
