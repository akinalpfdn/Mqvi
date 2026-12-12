#!/bin/sh
# Checks the iOS plugin's own MovePassphrase and MoveAuth against the server's vectors
# (server/services/voice_move_seal_test.go, voice_move_auth_test.go), run on macOS: the iOS app has
# no unit test target.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
vector=$(sed -n 's/^const sealVector = "\(.*\)"$/\1/p' "$root/server/services/voice_move_seal_test.go")
[ -n "$vector" ] || { echo "sealVector not found" >&2; exit 1; }
auth="$root/server/services/voice_move_auth_test.go"
key=$(sed -n 's/^[[:space:]]*moveKeyVector = "\(.*\)"$/\1/p' "$auth")
mac=$(sed -n 's/^[[:space:]]*moveMACVector = "\(.*\)"$/\1/p' "$auth")
move=$(sed -n 's/^[[:space:]]*moveVector    = `\(.*\)`$/\1/p' "$auth")
[ -n "$key" ] && [ -n "$mac" ] && [ -n "$move" ] || { echo "move auth vectors not found" >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
{
  printf 'import Foundation\nimport CryptoKit\n'
  sed -n '/^\/\/ MARK: - move-seal (/,/^\/\/ MARK: - move-seal end/p' "$root/client/ios/App/App/NativeVoicePlugin.swift"
  cat <<'SWIFT'
let vector = CommandLine.arguments[1]
var failed = false
func check(_ ok: Bool, _ what: String) {
    print((ok ? "ok   " : "FAIL ") + what)
    if !ok { failed = true }
}
check(MovePassphrase.open(sealedHex: vector, oldPassphrase: "old-room-passphrase", channelId: "ch-b") == "target-room-passphrase",
      "opens the server's vector with the old room's passphrase")
check(MovePassphrase.open(sealedHex: vector, oldPassphrase: "another-room-passphrase", channelId: "ch-b") == nil,
      "does not open with another room's passphrase")
check(MovePassphrase.open(sealedHex: vector, oldPassphrase: "old-room-passphrase", channelId: "ch-c") == nil,
      "does not open for another channel")
check(MovePassphrase.open(sealedHex: "zz", oldPassphrase: "old-room-passphrase", channelId: "ch-b") == nil,
      "does not open what is not hex")
let (key, mac, move) = (CommandLine.arguments[2], CommandLine.arguments[3], CommandLine.arguments[4])
check(MoveAuth.verifies(move: move, macHex: mac, keyHex: key), "verifies the server's MAC with the user's key")
check(!MoveAuth.verifies(move: move, macHex: mac, keyHex: String(repeating: "00", count: 32)), "refuses it under another key")
check(!MoveAuth.verifies(move: move.replacingOccurrences(of: "ch-b", with: "ch-x"), macHex: mac, keyHex: key),
      "refuses a changed move")
check(!MoveAuth.verifies(move: move, macHex: "", keyHex: key), "refuses a move without a MAC")
exit(failed ? 1 : 0)
SWIFT
} > "$work/check.swift"
swift "$work/check.swift" "$vector" "$key" "$mac" "$move"
