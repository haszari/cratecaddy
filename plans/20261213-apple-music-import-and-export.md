# Apple Music import and export

Two features:

1. **Scheduled Apple import** — a job exports the Music app library to XML, then imports it. `cratecaddy` can enable, disable, inspect and run it on demand.
2. **Bulk export to Apple Music** — track Songs edited since they were last imported/exported, review the delta, and export them back to every Apple Music copy. Resumable, auditable, safe.

Naming is strictly **import** (Apple Music → Library) and **export** (Library → Apple Music). No “save”, “sync” or “write” in user-facing names. No macOS notifications anywhere; logs and status only.

---

## Goals

- Daily Apple import with one toggle, production-installed, logged, inspectable.
- A Song is dirty when edited after its last import or export. Dirty is derived; no flag.
- Bulk export, ordered oldest edit first, with progress and resumability.
- Per-Song export outcome and error reason persisted for the next attempt.
- Per-Song export history: what was exported, when, to which IDs.
- Modernise the Apple bridge: argv, no interpolation, clearing works, verified writes.
- Fix the import merge bugs that would otherwise make dirty tracking unsafe.

## Non-goals

- Single-song and selection export UI. Removed for MVP; the API can support them later.
- Import as an API/async job. Import stays a direct-DB script for now.
- Grooming stale Apple IDs (separate follow-up).
- History compaction for debounced edits (separate follow-up).
- Genre/grouping write-order normalisation (issue #22).
- Updating `title`/`artist` from Apple on clean Songs.
- Notifications of any kind.

---

## Domain language additions

- **Dirty** — a Song whose editable metadata has been edited more recently than its last successful import or export.
- **Export session** — one run of the bulk exporter. Counts only; Song state is the source of truth.
- **Export target** — one Apple Music persistent ID written for a Song. A Song may have several.
- **Export history** — History entries marked with `exportSessionIds`.

Update [CONTEXT.md](../CONTEXT.md) accordingly, and remove the stale claim that favourite is editable in the app. Favourite always comes from Apple; its lag is expected.

---

## Data model

### Song

Add:

```ts
lastEditedAt?: Date          // last edit to an editable field
importedFromAppleMusicAt?: Date        // last import that took editable values from Apple
exportedToAppleMusicAt?: Date        // last complete, verified export

lastExportSessionId?: ObjectId
lastExportAttemptAt?: Date
lastExportOutcome?: 'ok' | 'failed' | 'skipped'
lastExportErrorCode?: 'noAppleMusicId' | 'trackNotFound' | 'timeout'
                    |  'musicUnavailable' | 'permissionDenied'
                    |  'writeFailed' | 'verificationFailed'
lastExportErrorMessage?: string
```

**Dirty predicate**

```
lastEditedAt != null
  && lastEditedAt > max(importedFromAppleMusicAt ?? epoch, exportedToAppleMusicAt ?? epoch)
```

Mongo:

```js
{ $expr: { $gt: [
  { $ifNull: ['$lastEditedAt', new Date(0)] },
  { $max: [
    { $ifNull: ['$importedFromAppleMusicAt', new Date(0)] },
    { $ifNull: ['$exportedToAppleMusicAt', new Date(0)] },
  ]},
]}}
```

21k Songs: collection scan is acceptable. No persisted boolean.

**Editable fields** (these set `lastEditedAt`): `title`, `artist`, `genres`, `grouping`, `bpm`, `keyCamelot`, `rating`, `year`.

**Provenance fields** (never set `lastEditedAt`): `sources`, `appleMusicIds`, `canonicalAppleMusicId`, `duration`, `album`, `favorite`, all export-state fields.

### History

- Add `'export'` to `sourceType`.
- Add `exportSessionIds: ObjectId[]`, multikey indexed.
- Keep `snapshot` as the editable revision. Do not add `album`.
- **Append-only**: remove the five-minute in-place merge. Keep “identical snapshot → no new entry”.
- **Centralise creation** in a Song `post('save')` hook:
  - Trigger when the document is new or an editable field is modified.
  - Caller context via `song.$locals.history = { sourceType, importMeta }`; default `'manual'`.
  - Export-state-only updates do not create revisions.
  - Remove the explicit `pushHistory` calls from `songService` and the import script.
  - This fixes `createSong` and `updateSong` bypassing History.
- `dateEdited` for an import revision is the same timestamp as `importedFromAppleMusicAt`.

### ExportSession

```ts
{
  _id: ObjectId,
  kind: 'bulk',
  status: 'running' | 'completed' | 'stopped' | 'interrupted',
  startedAt: Date,
  finishedAt?: Date,
  stopRequested: boolean,
  plannedCount, attemptedCount, okCount, failedCount, skippedCount
}
```

Counts only. Membership for a session comes from History (`exportSessionIds`) for successful Songs, and from `Song.lastExportSessionId` for failures while it is the latest attempt.

---

## Import from Apple Music

### Merge policy

Field classes:

- **Provenance**: always refreshed from Apple — `sources`, `appleMusicIds`, `canonicalAppleMusicId`, `duration`, `album`.
- **Favourite**: always from Apple, including on dirty Songs. Never advances `importedFromAppleMusicAt`.
- **Editable**:
  - Clean Song → take Apple’s values.
  - Dirty Song → keep local values for single-value fields; genres/grouping still union-merge; do not advance `importedFromAppleMusicAt`.
  - `title`/`artist` remain untouched (current behaviour, deferred).

### Bug fixes (in scope)

1. Pass `persistentId` to `findMatchingSong` from `import-apple-music.ts`. Prevents duplicate Songs after a local title/artist edit.
2. Compute `existingDate` from the **previous** sources, excluding the incoming source, so single-value merge can actually fire.
3. If the incoming value has a date and there is no previous baseline date, incoming wins.
4. `importedFromAppleMusicAt` advances only when editable values were taken from Apple.
5. Favourite updates must not advance `importedFromAppleMusicAt` for dirty Songs.
6. All History writes move to the model hook; import no longer calls `pushHistory` directly.
7. The export marker must not be attached to a mutated revision (append-only History).

### Merge mechanics

- Match: persistent ID first, then `artistTitleNormalized` + duration tolerance.
- Import source type: `'applemusic'`.
- Import revision `dateEdited` == `importedFromAppleMusicAt`.
- Dirty Songs: apply provenance + favourite + union genres/grouping, skip single-value editable fields, leave `importedFromAppleMusicAt`.
- Clean Songs: apply everything, set `importedFromAppleMusicAt = now`.
- When a dirty Song’s genres/grouping change via union, the model hook creates a revision and bumps `lastEditedAt`; the Song stays dirty.

### Deferred import debt

- Title/artist updates from Apple on clean Songs.
- Direct-DB import replaced by an API/async job.
- N+1 query performance on 30k tracks.
- Favourite update un-star count bug (issue #19) — investigate, fix only if reproducible and safe.

---

## Export to Apple Music

### Core writer — `src/api/src/services/appleMusicExport.ts`

Replace `appleMusicWrite.ts`.

- Static AppleScript passed with `-e`; values via **argv**. No interpolation, no escaping helper.
- `execFile('/usr/bin/osascript', ['-e', SCRIPT, ...args])`; no shell.
- One invocation per Song, all target IDs included. Protocol:
  - `argv[1]`: target IDs joined by `\n` (hex IDs, safe)
  - `argv[2..]`: title, artist, genre string, grouping string, bpm, rating, year, musical key, AIFF flag
- Write **every** writable field every time:
  - strings always set; `""` clears
  - `bpm`, `rating`, `year` set to `0` when empty
  - genre/grouping joined with `, `
  - key stored in `comment` as `musicalKey=<key>`; preserve surrounding comment text
  - AIFF prefix maintained
  - **album is not written**
  - **favourite is not written** (Apple-owned)
- Per-target results: `ok`, `trackNotFound`, `writeFailed`.
- Read back and verify each target. `verificationFailed` if values do not match.
- 30 s timeout.
- Preflight Apple event checks Music availability/permission before a session.
- Song is `ok` only when every target is `ok` and verified.

Error codes: `noAppleMusicId`, `trackNotFound`, `timeout`, `musicUnavailable`, `permissionDenied`, `writeFailed`, `verificationFailed`.

### Export session service

`exportSongs(ids, { kind: 'bulk' })`:

1. Acquire the single Apple-write mutex; refuse if a session is running.
2. Refuse if the scheduled import holds the shared lock.
3. Create `ExportSession`, preflight, then loop.
4. Eligible Songs: dirty and at least one Apple Music ID, ordered `lastEditedAt` ascending.
5. For each Song:
   - capture `lastEditedAt` and the latest History revision ID
   - call the writer for all targets
   - append `exportSessionIds` to the captured revision on success
   - conditional update `{ _id, lastEditedAt: captured }`:
     - success: `exportedToAppleMusicAt = now`, session id, attempt time, outcome `ok`
     - failure: attempt time, session id, outcome `failed`, error code/message; leave `exportedToAppleMusicAt`
   - if the guard misses (edited during export), do not advance `exportedToAppleMusicAt`; Song remains dirty
6. One attempt per Song per session. Failures stay dirty for the next `start`.
7. `musicUnavailable` / `permissionDenied` abort the session immediately.
8. Stop is cooperative, between Songs.
9. On API start, mark stale `running` sessions `interrupted`.
10. No notifications; log summary and errors.

### API

```
GET  /api/export-to-apple-music/status
POST /api/export-to-apple-music/start
POST /api/export-to-apple-music/stop
GET  /api/export-to-apple-music/sessions?page&limit
GET  /api/export-to-apple-music/sessions/:id
GET  /api/exports/pending?page&limit
```

- `status`: `{ state, session?, lastSessions[], pendingCount, unexportableCount }`.
- `start`: idempotent; no-op when already running; empty queue returns current status.
- `stop`: sets `stopRequested`; status remains `running` until the current Song finishes.
- `sessions/:id`: summary + Songs this session exported (from History markers) + failures still pointing at it.
- `pending`: dirty Songs **with** an Apple ID, oldest edit first, paginated (`limit=100`), each with a server-computed `delta` and `baselineAt` (null when no import/export has established a baseline).
- Delta baseline: latest History revision at or before `max(importedFromAppleMusicAt, exportedToAppleMusicAt)`. Fields: `title`, `artist`, `genres`, `grouping`, `bpm`, `keyCamelot`, `rating`, `year`. Render key as musical key; arrays as tokens. `{ field, from, to }`.
- Songs without an Apple ID are excluded from the list and counted as unexportable.

### UI

Route `/bulk-export-to-apple-music`, API shell only. Link in the Home header (FilterBar nav group, Home only).

Page, now → old:

1. **Status card**
   - title of the work section: “Needs export” when idle, “Exporting…” while running
   - Start/Stop, `done/total`, current Song, ok/failed counts, last completed, abort reason
   - pending count and unexportable count
   - Start disabled when the queue is empty; Stop only while running
2. **Needs export table**
   - one list, oldest edit first; same order the worker processes
   - columns: Artist, Title, Edited, Status
   - status: queued, exporting, exported, failed; no filters
   - during a run, written rows stay visible until the session ends, then move into Export history
   - clicking a row expands one detail at a time: field delta (`from → to`), Apple Music copies (format + persistent ID), last error
3. **Export history**
   - sessions newest first, `limit=20`, “load older”
   - disclosure expands the same four-column table shape for that session
   - clicking a row expands the same detail shape: written field values or failure, Apple Music copies
   - one song detail at a time

Remove:
- existing single-song export control and result state
- existing multi-song export control and per-row ✓/✗ state
- `/api/songs/write-to-apple-music` and `/:id` endpoints
- `appleMusicWrite.ts`

The History panel in `SingleSongMetadataEditForm` gains export markers: “Exported to Apple Music” with session timestamps. Repeated exports of one revision list multiple sessions, sharing the revision snapshot.

---

## Scheduled Apple import

### CLI

```
cratecaddy schedule-apple-import on
cratecaddy schedule-apple-import off
cratecaddy schedule-apple-import status
cratecaddy schedule-apple-import run-now
```

- `on`: read `APPLE_IMPORT_TIME` (default `04:00`), run a verification export, install and bootstrap the launchd agent. If verification fails, do not enable and explain the error.
- `off`: bootout and remove the agent.
- `status`: on/off, schedule time, next run, last run summary from state.
- `run-now`: run the installed job in the foreground so output is visible.
- `cratecaddy status` gains one line: scheduled Apple import on/off, last run result.

Config in `~/.cratecaddy/config.env`:

```
APPLE_IMPORT_TIME=04:00
```

### Files

- `macos/com.cratecaddy.apple-export-import.plist` — `StartCalendarInterval`, `LimitLoadToSessionType: Aqua`, `RunAtLoad: false`, `PATH`, `LANG`, placeholders for time, CLI path, log.
- `scripts/apple-export-import` — the job script, installed to `~/.cratecaddy/bin/apple-export-import`.
- `cratecaddy install` copies both; `uninstall` removes the agent.

### Job behaviour

1. Acquire `~/.cratecaddy/apple-jobs.lock`; stale PID locks are ignored and replaced.
2. If an export session is running, wait up to 15 minutes (poll `/api/export-to-apple-music/status`), then log skip and exit 0.
3. Export the library via a static AppleScript taking the output path as argv. Music is launched if needed and left running. Log the launch.
4. Write to a temp file; validate with `plutil` that the plist `Date` is fresh and `Tracks` is non-empty; atomically rename to `~/.cratecaddy/imports/apple-music-library.xml`; keep a dated copy; prune dated copies older than 7.
5. Run `cratecaddy import-xml prod apple <file>` from the installed runtime. Import only after a successful export.
6. Write `~/.cratecaddy/apple-export-import-state.json`: start/end, result, counts, duration, error.
7. Log every step to `~/.cratecaddy/apple-export-import.log` **and** `logger -t cratecaddy`, so Console.app shows it.
8. Failure: log, non-zero exit, leave the previous export untouched. No notifications.

### Permission risk

`osascript` under launchd may have a different TCC identity than an interactive terminal. `on` must verify the job in the launchd context (bootstrap, then `launchctl kickstart -k`, then check state) and fail closed. Document the fallback: grant Automation access to the job’s parent process in System Settings, or run the export from the API process, which already has a working `osascript` identity.

---

## Props and tests

- `lastEditedAt` is set only by editable-field changes.
- `exportedToAppleMusicAt` is set only by a complete, verified, all-target export under the edit guard.
- History is append-only; an export marker always refers to the revision it was written against.
- Session docs are an index; deleting them never changes what is dirty.
- Import never advances `importedFromAppleMusicAt` without writing editable values from Apple.
- No notifications.

Testing:

- Add `node:test` unit tests for pure logic: dirty predicate, delta computation, merge decisions. Run with `tsx --test`.
- Manual smoke tests: scratch audio file added to Music, exported, verified, then removed; scheduled job run via `run-now` and via launchd; export page progress and resume; dirty after edit; import preserves dirty edits; import fixes duplicate matching.
- Extend [docs/smoke-tests.md](../docs/smoke-tests.md).

---

## Implementation order (waypoint commits when instructed)

1. **Model and History foundation** — Song fields, dirty predicate helper, post-save History hook, append-only History, route `createSong`/`updateSong` through it, shared types.
2. **Import fixes** — persistent-ID matching, date-merge fixes, dirty preservation, `importedFromAppleMusicAt` rules, favourite update guard, remove explicit `pushHistory`.
3. **Export writer** — argv AppleScript, clearing, per-target results, verification, timeout; remove old writer.
4. **Export session service and API** — lock, preflight, session worker, atomic per-Song updates, History markers, status/pending/session endpoints.
5. **Export page** — route, Home link, status card, needs-export table, delta panel, export history; remove old export controls and endpoints.
6. **Scheduled import** — job script, launchd template, CLI commands, install/uninstall, logging, state, lock.
7. **Docs and decisions** — CONTEXT, PRODUCTION, README, AGENTS, ADRs (dirty tracking, append-only History, argv export), smoke tests.
8. **Verification** — unit tests, manual smoke, build, no regression in static site.

---

## Risks

- TCC identity under launchd (mitigated by verification and fallback).
- Removing the edit-form export controls and endpoints is user-visible; the shared export service remains for re-adding them later.
- History growth after append-only change; compaction deferred.
- 21k-Song dirty scan; measured acceptable, indexed ordering if needed later.
- `osascript` write reliability varies by Music version; verification catches silent failures.
- Import performance unchanged and slow; deferred.
