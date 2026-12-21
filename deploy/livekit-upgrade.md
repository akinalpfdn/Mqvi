# LiveKit server upgrade

How to move a LiveKit SFU to a new release with a way back. Test first, production only after the
test checklist passes.

Target: **v1.14.0**. Read its release notes before upgrading: some changes can break clients or
tokens. None of them touch mqvi today:

- `publish=<suffix>` on `/rtc` is refused with a 400: no mqvi client sends it (web, Electron, the native
  apps and the game-capture helper all connect with their own token)
- `AddTrack` rejects a source that does not match the track kind: mqvi publishes mics and shares through
  the SDKs' own helpers, and the game-capture helper publishes a video track as `Screenshare`
- storing a data blob requires `canUpdateOwnMetadata`: mqvi stores no data blobs
- hidden participants are no longer counted in room updates, `ListRooms` and webhooks: mqvi sets no hidden
  grant and reads no participant counts
- a join token whose room configuration is over the metadata or attribute limits is refused with a 400,
  even for an existing room: mqvi tokens carry no room configuration
- webhook deliveries time out after 10 s per attempt: `/api/livekit/webhook` must answer within that

Store builds of the native apps already in users' hands meet the new server too: check them on test
(step 3) before production.

## Version pins

Every place that installs LiveKit names the same tested release. Move them together, after the test
checklist below has passed:

- `deploy/install.sh`: `LIVEKIT_VERSION`
- `deploy/start.sh` and `deploy/systemd/bootstrap.sh`: `LK_VERSION`
- `deploy/livekit-setup.sh`: `LK_VERSION`
- `deploy/livekit-setup.ps1`: the release tag in the GitHub API URL
- `docker-compose.dev.yml`: the `livekit/livekit-server` image tag
- `CONTRIBUTING.md`: the Linux download in the local LiveKit setup
- `architecture/deploy-and-selfhost.md`: the version named under "Known gaps"

## Test (`mqvi-test`)

LiveKit runs there as `mqvi-livekit.service`, with the binary at `/root/mqvi/livekit-server` and the
config at `/root/mqvi/livekit.yaml` (see `deploy/systemd/`).

### 1. Back up and fetch (nothing stops yet)

```bash
ssh root@<test-host> 'set -e
cd /root/mqvi
cp -p livekit-server "livekit-server.$(./livekit-server --version | awk "{print \$3}").bak"
cp -p livekit.yaml livekit.yaml.bak
case "$(uname -m)" in x86_64|amd64) A=amd64 ;; aarch64|arm64) A=arm64 ;; *) echo "unsupported arch"; exit 1 ;; esac
rm -rf /tmp/lk-new && mkdir /tmp/lk-new
curl -fsSL "https://github.com/livekit/livekit/releases/download/v1.14.0/livekit_1.14.0_linux_${A}.tar.gz" | tar xz -C /tmp/lk-new livekit-server
/tmp/lk-new/livekit-server --version
ls -l livekit-server*.bak livekit.yaml.bak'
```

Expect `livekit-server version 1.14.0` and the two backups listed.

### 2. Swap and restart (everyone in voice on test is dropped for a few seconds)

```bash
ssh root@<test-host> 'set -e
systemctl stop mqvi-livekit
install -m 755 /tmp/lk-new/livekit-server /root/mqvi/livekit-server
systemctl start mqvi-livekit
sleep 3
systemctl is-active mqvi-livekit
/root/mqvi/livekit-server --version
journalctl -u mqvi-livekit -n 40 --no-pager'
```

Expect `active`, `1.14.0`, and no `error` or `fatal` lines about the config in the log.

### 3. Check every client people run today

The apps in users' hands connect to the new server the moment production is upgraded, so all of
them are checked here first:

- [ ] Web (main build): join and leave a voice channel, mute, deafen, start a screen share, watch it from a second account
- [ ] Electron (Windows or macOS): the same, plus the smooth (E2EE) share
- [ ] Android app from the store: join, speak, screen off for a minute, watch a share
- [ ] iOS app from the store: join and speak
- [ ] LiveKit DM call between two updated accounts, including video, reconnect and hangup
- [ ] Server log: no webhook errors or timeouts (`journalctl -u mqvi-server -n 200 --no-pager | grep -i webhook`)

### Rollback

Step 1 named the backup after the version it replaced (`livekit-server.<old-version>.bak`); list it with
`ls /root/mqvi/livekit-server.*.bak` and put that name in place of `<old-version>`:

```bash
ssh root@<test-host> 'set -e
cd /root/mqvi
systemctl stop mqvi-livekit
cp -p livekit-server.<old-version>.bak livekit-server
cp -p livekit.yaml.bak livekit.yaml
systemctl start mqvi-livekit
./livekit-server --version'
```

## Production (`mqvi-livekit`)

Runs on its own host (x86_64): binary `/usr/local/bin/livekit-server`, systemd unit `livekit.service`,
config `/opt/livekit/livekit.yaml` (measured 2026-12-21; upgraded 1.9.11 → 1.14.0 the same day, backups next to
the binary and the config). Repeat steps 1–3 with those
paths, at a quiet hour, right before the first client release that needs the new server.

## Moving DM calls to LiveKit

DM calls now need LiveKit even when neither person has joined a voice channel.
Both participants need compatible clients. Schedule a maintenance window for the
switch. If clients still need the old call transport, stage explicit room support
on a compatible backend first. Installing the cutover backend removes that transport.

1. Back up the backend configuration and each LiveKit configuration. Start the
   backend with `MQVI_LIVEKIT_EXPLICIT_ROOMS=false`. Check that joining an empty
   voice channel creates its room through the backend. DM room grants remain off.
2. On **every** platform LiveKit instance, set `auto_create: false` under the
   existing `room:` section in `livekit.yaml`. Preserve other options. Restart each
   instance and verify a join-only token cannot create a missing room.
3. Set `MQVI_LIVEKIT_EXPLICIT_ROOMS=true` and restart the backend. This setting
   confirms the operator completed step 2. The backend cannot detect it.
4. Check channel entry and a two-account DM call. Reconnect, hang up, confirm the
   room was deleted and verify the same unexpired token cannot reopen it.
   Keep tokens out of logs and tickets.
5. Coordinate the web, Electron and mobile releases. Once the compatible builds
   are available to all supported users, set `MIN_APP_VERSION_ANDROID` and
   `MIN_APP_VERSION_IOS` to the respective first compatible **version names**.
   Restart the backend and check `GET /api/client-policy` for both minimums.
   Confirm an older build prompts for an update and a current one can call.
   Test notification actions on Android and locked-screen CallKit on iOS.
6. After validation, remove the retired standalone relay credentials and discovery
   URLs from the application environment. Stop the old relay only if nothing else
   uses it. Preserve all LiveKit networking and relay settings.

For rollback, restore a matching backend and client set. Disable DM room grants
before restoring any configuration that permits automatic room creation. Keep
automatic creation disabled while issued DM tokens are still valid.

### Release note

**Update required for calls.** Voice and video calls in direct messages now use
LiveKit. Both people need the latest app to call each other. Update on mobile,
restart the desktop app or reload the web app before calling.
