# Files and uploads

Verified against `main` at 2026-08-27.

## Shape

Server side: `services/upload_pipeline.go` is the shared path; the per-surface services
(`upload_service.go`, `dm_upload_service.go`, `feedback_upload_service.go`,
`report_upload_service.go`, `server_report_upload_service.go`) go through it.
`storage_service.go` owns disk, `file_cleanup_service.go` + `cleanup_service.go` own deletion,
`file_url_signer.go` owns egress signing.

Supporting packages: `pkg/files` (`locator.go`, `safemime.go`), `pkg/fileacl`, `pkg/signedurl`,
`pkg/antivirus` (`clamav.go`, `breaker.go`).

`refactor(uploads): two upload loops instead of six copies` (08-02) collapsed duplicated per-surface
loops — if you are adding a surface, use the pipeline, do not copy a loop.

## Layout and path safety

Per-type upload directories with **centralised path validation** (`pkg/fileacl`,
`feat(files): per-type upload dirs and centralized path validation`, 05-04). Directory listing is
blocked on `/api/uploads` and `/static/landing`.

`UPLOAD_DIR` and `UPLOAD_MAX_SIZE` come from config; the client limit must match the server's —
`fix(upload): align client limit with the server and stop silent drops` exists because it did not,
and oversize files were dropped without telling anyone.

`pkg/files/safemime.go` does MIME safe-serve: the stored extension decides the served type. **A file
stored without a real extension serves as `application/octet-stream`, and cross-origin `<img>` loads
are then blocked** — this bit the thumbnail work specifically.

## Quota

Per-user byte quota (`MQVI_DEFAULT_QUOTA_BYTES`), a running counter, with disk cleanup on delete
(`feat(storage): per-user upload quota with disk cleanup on delete`, 05-05).

Because it is a **running counter rather than a computed sum**, every path that stores or removes
bytes must adjust it, and a failure to release must not be silently swallowed —
`fix(uploads): report failed quota releases instead of dropping them` (08-02).

## Antivirus

ClamAV, via **unix socket** (`MQVI_CLAMAV_ADDR`, e.g. `unix:/run/clamav/clamd.ctl`), before storage.

Behaviour is fully configurable and the policies matter:

| Setting | Meaning |
|---|---|
| `MQVI_ANTIVIRUS_ENABLED` | master switch |
| `MQVI_ANTIVIRUS_TIMEOUT_SECONDS` | per-scan timeout (10) |
| `MQVI_ANTIVIRUS_MAX_SCAN_SIZE_MB` | above this, the too-large policy applies (25) |
| `MQVI_ANTIVIRUS_TOO_LARGE_POLICY` | `skip_with_log` by default |
| `MQVI_ANTIVIRUS_UNAVAILABLE_POLICY` | `allow_with_log` by default |
| `MQVI_ANTIVIRUS_CLEAN_CACHE_TTL_HOURS` / `INFECTED_CACHE_TTL_DAYS` | result caching (24h / 30d) |
| `MQVI_ANTIVIRUS_CIRCUIT_*` | failure threshold 3, window 30s, open 10s |

The **circuit breaker** (`pkg/antivirus/breaker.go`, generic breaker in `pkg/breaker`) stops a dead
clamd from turning every upload into a 10-second stall. Note the default `UNAVAILABLE_POLICY` is
*allow*, so a broken scanner degrades to unscanned uploads rather than a broken product — that is a
deliberate availability-over-strictness choice and worth re-confirming before claiming uploads are
always scanned.

Coded errors reach the client so it can explain itself: `upload_infected`,
`upload_scan_unavailable`, `upload_too_large_scan`, `upload_too_large`.

**Thumbnails are scanned too** (2026-07-21 decision) — a client-generated thumbnail is untrusted
input like any other upload.

## Thumbnails

Decision: 2026-07-21, "Chat attachment thumbnails: storage, signing and quota".

Every chat attachment stores a **companion thumbnail as a separate file**, with `thumb_url`, pixel
dimensions and `thumb_size` on the attachment row. Generated **on the client** — there is no
server-side image pipeline in this deployment.

Three properties, each learned the hard way:

1. **The thumbnail must be signed at every egress the original is.** The file endpoint is
   signature-gated, so an unsigned `thumb_url` 401s on every cross-origin client (Electron, mobile)
   while working fine on same-origin web.
2. **It needs a real extension**, or it serves as `application/octet-stream` and cross-origin
   `<img>` is blocked.
3. **It is charged to the uploader's quota**, capped at 5 MB. An uncharged thumbnail is an unmetered
   store — send a trivial file with a huge "thumbnail" and pay nothing. `thumb_size` is persisted
   rather than recomputed precisely so delete and orphan cleanup can give the bytes back.

Video attachments get a **poster frame** so the message list fetches no video bytes; on iOS the
poster is extracted **natively** because HEVC would otherwise yield nothing
(`feat(ios): extract video posters natively so iPhone HEVC gets a frame`).

## Upload transport (client)

Decision: 2026-07-20, "XMLHttpRequest for multipart uploads, fetch for everything else".

`uploadRequest()` lives in `client/src/api/client.ts` next to `apiClient`. **All 16 multipart call
sites use XHR; every JSON request stays on `fetch`.**

Reason: the Fetch API has **no upload progress event** — a spec-level gap. `xhr.upload.onprogress`
plus `xhr.abort()` is the only transport giving byte-level progress and a cancel that actually stops
the request. `fetch` with a `ReadableStream` body was rejected as Chromium-only, HTTP/2-dependent
and proxy-hostile, and this app sits behind Cloudflare.

**The cost, and it is a live regression risk:** auth behaviour — Bearer header, credentials, the 401
refresh-and-retry, the `APIResponse` envelope — is now implemented **twice**. Change one without the
other and uploads silently diverge from the rest of the API.

Related: **HTTP/3 (QUIC) is disabled at Cloudflare** (2026-07-20 decision) — read that entry before
re-enabling it.

## Stickers

Every user has the stickers they saved (`sticker_saved`, newest first), and packs that only group them: one
can be in several packs or in none, and deleting a pack leaves its stickers saved
(`services/sticker_service.go`, `repository/sqlite_sticker.go`, migrations `126` to `131`). A message is a sticker when its
row has a `sticker_id`; its stored text is the fixed word `Sticker`, which older apps, push and lists show.

- **One picture, one row, one file** (`sticker_files`, unique by hash), however many people keep it. A row
  goes when nobody saved it and no message uses it: the nightly sweep drops the row, then the orphan walk the file.
  A new place that refers to a sticker must be added to `DeleteUnused`.
- **An admin takes one down from a report** (`services/sticker_moderation_service.go`). The picture is copied to
  `removed-stickers/`, which only platform admins open; one transaction marks the row removed, points it at the copy, takes
  the sticker from everyone who saved it or could send it and resolves the report; then the old file is deleted, by the
  retry queue if the disk refuses. Every copy has a name of its own, so of two admins at once the loser deletes only
  their own, and old links never open the picture again. `sticker_removed` goes to every client, which hides it wherever it
  is shown (`stickerStore.removedIds`). The row is only changed while the sticker still has the address that was copied; if
  another admin put it back in between, the removal starts over, so no picture is lost unasked. A client that was away learns it from the message data or the missing file; a
  picture its browser holds can show for up to an hour.
- **A removed row's hash stops the same bytes coming back.** An edited copy has another hash and is not caught.
- **Putting it back** is the same move the other way. The messages show it again, and `sticker_restored` makes clients read
  the conversations that have it anew, because the address changed: spread over three seconds and only on screen, the
  others on their next visit (`stores/shared/fileLinks.ts`). Nobody has it saved until they save it again.
- **Deleting it for good** (`purged_at`, migration `131`) deletes the picture and keeps the block. It leaves the admins' list.
- **A report of a sticker message keeps the sticker** (`reports.sticker_id`, migration `130`), taken from the stored
  message. While the report is open the sweep leaves the picture.
- **Quota is charged to everyone who saved it**, once however many packs it is in. The charge is in the insert's transaction,
  and a trigger on `sticker_saved` gives it back, so cascades are covered.
- **Who may send it is checked in the transaction that stores the message** (`claimSticker`), for channel,
  DM and group alike. A refusal is a 400: clients read 403/404 on a send as having lost the conversation.
- **One can be sent without being saved** (`sticker_outgoing`, migration `127`, `POST /api/stickers/outgoing`):
  what an Android keyboard inserts goes out at once and is not saved. The newest 30 stay sendable for 7 days
  and are charged like kept ones while they do; a trigger gives the charge back.
- **Saving a received one names the message**, not the sticker, and the server checks that the user can
  read that message.
- Type, size and length come from the file's own bytes (`pkg/imageinfo`), never from its name or header.
- **A device downloads only what changed.** Triggers count a revision per user, per saved sticker and per pack.
  `GET /api/stickers?since=N` answers what was saved after `N`, the ids of what is gone, the changed packs (ids
  only) and the order of all packs; every write answers the step it made (`from`, `to`). The device that made a
  change puts it in by itself (`stores/stickerStore.ts`); `stickers_changed` carries the same step to the others.
  The newest 1000 deletions are remembered (`sticker_unsaved`); a copy older than that gets everything.
- An account keeps up to 2000 (`models/sticker.go`). A pack has no limit of its own.
- **A picture waits its turn** (`components/stickers/usePictureLoad.ts`): the endpoint takes 200 files at once and 33 a
  second from one address, avatars included, so a client starts 100 and then 25 a second, newest in view first, and never
  asks for one that flew by. A failure is tried again after 1, 3, 10 and 30 seconds and when the connection is back;
  the mark for a missing one shows after the third. When the link had run out, open conversations are read for new ones.
- **Its signed address is the same for an hour** (`SignShared`), so a sticker shown many times is
  downloaded once. Every other file still gets a new address in each answer.

Not in voice-channel chat, and refused in encrypted conversations.

**Importing on Android** (`StickerFinderPlugin.kt`, `StickerSearch.kt`): the app has no storage permission.
The user allows one folder in the system's picker, and the search below it takes small pictures from folders
named after stickers. Nothing is uploaded that the user did not mark.

What is saved already is left out of the list. The phone hashes the files off the main thread, 48 at a time, and
the page shows only those it has compared, so no cell moves later. The hashes are kept by file, size and time
(`FingerprintStore.kt`, in the cache folder), so the next search reads only new files. A picture that was scaled
down has another hash than its file: the device remembers which file became which sticker
(`utils/stickerSources.ts`). Whether it is still saved is always asked of the library, so a deleted one is listed again.

## Deletion and cleanup

Soft delete with 30-day recovery for accounts and servers; tombstone hard-delete preserves message
history. An **embedded daily cleanup worker** handles soft-delete TTL, orphan files and disk-delete
retries.

**Trap:** the orphan sweep once deleted files it had no source record for
(`fix(cleanup): stop the orphan sweep deleting files it has no source for`, 07-14). A sweep that
deletes on *absence of evidence* is the wrong default; `services/cleanup_orphan_test.go` guards it.

## Viewer

In-app overlay viewer for image / video / audio / pdf / docx / xlsx
(`feat(client): in-app overlay viewer…`, 05-13). Report and feedback attachments open in it too.
Electron copies images via the native clipboard.

## Things to check when touching this area

- Does the change adjust the quota counter on **both** the store and the release path?
- Is the new URL signed **at egress**, not stored signed? (1-hour TTL — see
  `auth-and-permissions.md`.)
- Does the stored file have a real extension?
- If it is client-supplied, is it scanned?
- If it is a new multipart call site, does it use `uploadRequest()` rather than `fetch`?
