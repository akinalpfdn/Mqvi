#!/bin/sh
# Opens the server's move-seal test vector (server/services/voice_move_seal_test.go sealVector) with the
# iOS plugin's own MovePassphrase, run on macOS: the iOS app has no unit test target.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
vector=$(sed -n 's/^const sealVector = "\(.*\)"$/\1/p' "$root/server/services/voice_move_seal_test.go")
[ -n "$vector" ] || { echo "sealVector not found" >&2; exit 1; }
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
exit(failed ? 1 : 0)
SWIFT
} > "$work/check.swift"
swift "$work/check.swift" "$vector"
