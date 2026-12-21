#!/usr/bin/env bash
# Run on the release AAB, including the signed bundle before uploading to Play.
# Unit tests run before R8. In 2.0.0 it compiled getPermissionStates to throw null.
set -euo pipefail
bundle=${1:?Usage: bash scripts/check-android-push.sh path/to/app-release.aab}
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
tools=("$sdk"/build-tools/*/dexdump)
dump=${DEXDUMP:-${tools[${#tools[@]}-1]}}
[[ -x "$dump" ]] || { echo "Set DEXDUMP to the Android SDK dexdump binary" >&2; exit 1; }

dex=$(mktemp)
trap 'rm -f "$dex"' EXIT
unzip -Z1 "$bundle" | grep -E '^base/dex/classes[0-9]*\.dex$' |
while read -r entry; do
    unzip -p "$bundle" "$entry" > "$dex"
    "$dump" -a -d "$dex"
done | LC_ALL=C awk '
    /VISIBILITY_RUNTIME .*name="PushNotifications".*alias="receive".*android.permission.POST_NOTIFICATIONS/ { permission = 1 }
    /Annotations on method .*permissionsCallback/ { getline; if (/VISIBILITY_RUNTIME .*PermissionCallback;/) callback = 1 }
    /\|\[[0-9a-f]+\] / {
        plugin = /com\.getcapacitor\.Plugin\.getPermissionStates:/
        bridge = /com\.getcapacitor\.Bridge\.getPermissionStates:/
        request = /pushnotifications\.PushNotificationsPlugin\.requestPermissions:/
    }
    request && /;\.getPermissionState:/ { requested = 1 }
    plugin && /Bridge;\.getPermissionStates:/ { delegates = 1 }
    plugin && /return-object/ { result = 1 }
    bridge && /CapacitorPlugin;\.permissions:/ { reads = 1 }
    bridge && /Permission;\.strings:/ { strings = 1 }
    bridge && /return-object/ { returns = 1 }
    END {
        if (!delegates || !result || !reads || !strings || !returns) {
            print "FAIL: compiled permission lookup must read permissions and return a result"
            exit 1
        }
        if (!permission || !callback || !requested) {
            print "FAIL: missing notification permission, callback or request"
            exit 1
        }
        print "OK: Capacitor push permission lookup and callback present in release DEX"
    }
'
