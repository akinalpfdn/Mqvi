<p align="center">
  <img src="icons/mqvi-icon-512x512.png" alt="mqvi" width="80" />
</p>

<p align="center">
  <b>An open-source communication platform for voice, video and text.</b><br/>
  Create an account at <a href="https://mqvi.net">mqvi.net</a> and start talking, or host the whole thing yourself.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="License: AGPL-3.0" /></a>
  <a href="https://github.com/akinalpfdn/Mqvi/stargazers"><img src="https://img.shields.io/github/stars/akinalpfdn/Mqvi?style=flat" alt="Stars" /></a>
  <a href="https://github.com/akinalpfdn/Mqvi/releases/latest"><img src="https://img.shields.io/github/v/release/akinalpfdn/Mqvi" alt="Latest release" /></a>
  <a href="https://github.com/akinalpfdn/Mqvi/commits/main"><img src="https://img.shields.io/github/commit-activity/m/akinalpfdn/Mqvi" alt="Commit activity" /></a>
  <img src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20iOS%20%7C%20Android-lightgrey" alt="Platforms" />
</p>

<p align="center">
  <a href="https://github.com/akinalpfdn/Mqvi/releases/latest/download/mqvi-setup.exe"><img src="icons/btn-windows.svg" alt="Download for Windows" height="48" /></a>&nbsp;&nbsp;
  <a href="https://github.com/akinalpfdn/Mqvi/releases/latest/download/mqvi-setup.dmg"><img src="icons/btn-macos.svg" alt="Download for macOS" height="48" /></a>&nbsp;&nbsp;
  <a href="https://github.com/akinalpfdn/Mqvi/releases/latest/download/mqvi-setup.AppImage"><img src="icons/btn-linux.svg" alt="Download for Linux" height="48" /></a>
  <br />
  <a href="https://apps.apple.com/us/app/mqvi-voice-chat-communities/id6761312531"><img src="icons/btn-appstore.svg" alt="Download on the App Store" height="48" /></a>&nbsp;&nbsp;
  <a href="https://play.google.com/store/apps/details?id=com.akinalpfdn.mqvi"><img src="icons/btn-googleplay.svg" alt="Get it on Google Play" height="48" /></a>
</p>

<p align="center">
  <sub>Over 1,000 registered accounts</sub>
</p>

<p align="center">
  <a href="https://mqvi.net">Website</a> &middot;
  <a href="#features">Features</a> &middot;
  <a href="#privacy-what-we-hold-and-what-we-never-do">Privacy</a> &middot;
  <a href="#self-hosting">Self-Host</a> &middot;
  <a href="ARCHITECTURE.md">Architecture</a> &middot;
  <a href="README.tr.md">🇹🇷 Türkçe</a>
</p>

<p align="center">
  <img src="docs-assets/demo.gif" alt="mqvi in use" width="860" />
</p>

---

## Features

- ✅ **Screen sharing that does not cost you frames** — on Windows a native Rust pipeline captures via
  Windows Graphics Capture and encodes on the GPU through Media Foundation, publishing straight to
  the SFU instead of making the browser do it.
- ✅ **Five platforms from one codebase** — Windows, macOS, Linux, iOS and Android, with auto-update
  and differential patching on desktop and native call handling on mobile.
- ✅ **Servers, channels and roles** — categories, per-channel permission overrides, invites, join
  approval, public discovery, pinning and full-text search.
- ✅ **Voice that behaves** — push-to-talk or voice activity detection, per-user volume, two
  noise-suppression engines, AFK disconnect, and permission changes that take effect mid-call rather
  than at the next join.
- ✅ **No phone number and no ID, ever** — email is optional.
- ✅ **Self-hostable in one command** — the same platform, on your own machine, with no runtime to
  install.
- 🔜 **End-to-end encryption** — not on today, for messages or for calls. The first version for
  messages, on the Signal protocol design, is switched off while it is replaced with MLS. For voice
  and video it is planned.
- 🚧 **Plugin and bot API** — planned.

<p align="center">
  <img src="docs-assets/hero.webp" alt="Channels and chat" width="820" /><br/>
  <sub>Servers, channels and chat</sub>
</p>

<p align="center">
  <img src="docs-assets/mobile.webp" alt="The same chat on a phone" width="260" /><br/>
  <sub>The same chat on a phone — iOS and Android from the same codebase</sub>
</p>

<p align="center">
  <img src="docs-assets/voice.webp" alt="Voice channel with screen sharing" width="820" /><br/>
  <sub>A voice channel, someone sharing their screen</sub>
</p>

---

## Privacy: what we hold, and what we never do

Being precise about this is worth more than a slogan.

**Never collected** — phone numbers, government ID, contact lists, advertising or behavioural
profiles. Email is optional. No tracking, no analytics SDK, nothing sold or shared with anyone.

**Held on mqvi.net** — your account, friend list, server memberships and messages. Messages are not
end-to-end encrypted at the moment, so the server can read them. Those sent earlier with encryption
on stay encrypted, and the server still cannot.

**Voice and video** are encrypted on the way to the voice server and from there to the others in the
call. They are not end-to-end encrypted, so whoever runs that voice server could access them. That is
us, unless you point your server at your own.

If you would rather none of it touched our machines, that option is a single command away — and the
fact that it exists is what makes the rest of this checkable rather than a promise.

---

## Self-hosting

Two ways, depending on how much you want to run.

**Your own voice server, our accounts.** Keep using mqvi.net normally; only voice and video traffic
moves to your machine. One line, and 1 GB of RAM is enough.

**The whole platform.** Accounts, messages, files, voice — all yours:

```bash
curl -fsSL https://raw.githubusercontent.com/akinalpfdn/Mqvi/main/deploy/install.sh | sudo bash
```

That is the whole thing. The installer creates a dedicated system user, fetches a prebuilt binary
with the frontend embedded, stands up a LiveKit SFU, generates your secrets, installs hardened
systemd units, and configures Caddy with automatic HTTPS. No Go, Node.js or Docker required. No
domain required either — it falls back to a free `sslip.io` hostname and still gets a real
certificate, because browsers block microphone and screen share without HTTPS.

Both modes, with backups, ports and configuration: **[SELF-HOSTING.md](SELF-HOSTING.md)**.

---

## How it works

```
   HOSTED  (the usual way)                    FULL SELF-HOST

   mqvi.net ── accounts, friends, DMs         your server
        │                                     ├── accounts
        ├── your servers & channels           ├── channels & messages
        │                                     ├── voice — your SFU
        └── voice ── ours, or point it        └── files
                     at your own SFU
```

One account on mqvi.net carries your identity, friends and memberships, so there is nothing to set
up to start using mqvi. **Servers** — where channels and voice live — can be hosted by us or by you,
and you can mix the two.

---

## How it compares

Checked in August 2026. Where a competitor is better, the table says so.

|  | mqvi | Discord | Matrix / Element | Stoat |
|---|---|---|---|---|
| Open source | ✓ AGPL-3.0 | ✗ | ✓ | ✓ AGPL-3.0 |
| Self-hostable | ✓ | ✗ | ✓ | ✓ |
| Standing up your own server | one command | — | involved | Docker Compose |
| Voice & video E2EE | ✗ planned | ✓ every call | ✓ (Element Call) | ✗ planned |
| Message E2EE | ✗ being replaced with MLS | ✗ | ✓ on by default in DMs | ✗ planned |
| Phone or ID to sign up | never | often | never | never |
| Federation | ✗ | ✗ | ✓ | ✗ |
| Bots and third-party apps | ✗ planned | ✓ large ecosystem | ✓ | — |
| Independent audit of the crypto | ✗ | ✓ | ✓ | — |

The two E2EE rows and the last three are the ones mqvi loses, and they are the honest reasons to pick
something else:

- **No end-to-end encryption today.** Discord encrypts calls that way, and Matrix both calls and DMs.
  mqvi does neither at the moment.
- **No federation.** Matrix's whole point is that servers talk to each other. mqvi's do not, and
  it is not on the roadmap.
- **No bot or app ecosystem.** Discord's is enormous and a decade old. mqvi has none at all.
- **The encryption has not been independently audited.** The primitives come from `@noble/curves`,
  which Cure53 and Trail of Bits have audited — but this project's own X3DH, Double Ratchet and
  Sender Key implementation, now switched off, was never reviewed by anyone outside it. Discord's DAVE protocol was
  audited by Trail of Bits; Matrix's vodozemac has been audited too. If your threat model is
  serious, that difference matters and you should know about it before trusting this.

What mqvi does have that the others do not: a genuinely one-command install of the *entire*
platform.

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Go — `net/http` + `gorilla/websocket` |
| Database | SQLite (`modernc.org/sqlite`, pure Go) with FTS5 trigram search |
| Frontend | React + TypeScript + Vite, Zustand, hand-written CSS with theme tokens |
| Desktop | Electron |
| Mobile | Capacitor (iOS + Android) |
| Voice/Video | LiveKit, self-hosted |
| Messaging E2EE | Switched off until MLS; older messages use Signal Protocol, Sender Keys, `@noble/curves` |
| Native | Rust + Media Foundation + Windows Graphics Capture for GPU screen capture |
| Auth | JWT access + refresh |

The server compiles to a **single static binary** with the frontend embedded — that is why the
one-command install needs no runtime.

---

## Development

```bash
git clone https://github.com/akinalpfdn/Mqvi.git && cd Mqvi

cd server && go run .          # backend
cd client && npm install && npm run dev   # frontend, separate terminal
npm run electron:dev           # desktop shell, from the repo root
```

You need Go 1.26.12+, Node 22+, and a LiveKit server for voice — `deploy/livekit-setup.sh` sets one up
locally in a few seconds.

**[ARCHITECTURE.md](ARCHITECTURE.md)** explains how the pieces fit together: the layering, the
WebSocket hub, how voice channels bind to LiveKit instances, the encryption model, and the testing
conventions. Deeper per-subsystem notes, including the reasoning behind decisions that look odd,
live in [`architecture/`](architecture/).

---

## Contributing

Contributions are welcome. Please read the [Contributing Guide](CONTRIBUTING.md) before opening an
issue or a pull request, and [ARCHITECTURE.md](ARCHITECTURE.md) before your first change.
Security reports go through [SECURITY.md](SECURITY.md), never a public issue.

---

## License

[AGPL-3.0](LICENSE) — free to use, modify and self-host, including inside your organisation. If you
distribute a modified version or offer it to others over a network, you must publish your source
under the same licence. Commercial use outside those terms requires a
[separate licence](COMMERCIAL-LICENSE.md). Contribution terms are in [CLA.md](CLA.md).
