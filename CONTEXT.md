# Crate Caddy — Domain Language

## Library

The complete set of Songs CrateCaddy manages. The Library is CrateCaddy's own data, not a mirror of a music player: Apple Music, Rekordbox and djay Pro are external systems that exchange Songs with it via Import and Export. A Snapshot is a filtered copy of the Library. See [ADR-0015](./docs/adr/0015-library-is-own-model-not-player-mirror.md).

## Song

A single track in the library. Source of truth: the `Song` MongoDB document.

### Current values

The top-level fields on Song (`title`, `artist`, `album`, `duration`, `genres`, `bpm`, `keyCamelot`, `rating`, `year`, `grouping`, `favorite`) are the **current effective values** at all times. There is no layered-override or merge-at-read model. Every write — whether from import or manual edit — overwrites these fields directly. Last write wins.

### Dirty

A Song is **dirty** when it has a local edit that has not been exported to Apple Music. Dirty is derived from timestamps, not stored as a flag:

- `lastEditedAt` — last change to an editable field (`title`, `artist`, `genres`, `grouping`, `bpm`, `keyCamelot`, `rating`, `year`).
- `importedFromAppleMusicAt` — last import that took editable values from Apple Music.
- `exportedToAppleMusicAt` — last complete, verified export to every Apple Music copy.

```
dirty = lastEditedAt > max(importedFromAppleMusicAt, exportedToAppleMusicAt)
```

`favorite` is Apple-owned: it is imported, never exported, and never makes a Song dirty. `album` is imported and shown, never edited or exported.

### History

A separate `History` collection records every write to a Song. Each entry is a **full snapshot** of the Song at that moment (all editable fields), plus `importMeta` for per-source provenance. This is the safety net for recovery and audit.

### Sources

The Song document keeps a lightweight `sources[]` array for display and file-type identity only.

```
{ sourceType, format: 'aiff'|'wav'|'alac'|'aac'|'mp3'|'applemusicstream',
  appleMusicId?: string, filePath?: string }
```

- `format`: codec or container type. `'applemusicstream'` indicates a remote Apple Music track (cloud icon in UI). Lossless formats (`aiff`/`wav`/`alac`) show a gem icon in UI.
- Source-specific streaming IDs (`appleMusicId`) distinguish tracks from different streaming providers.

Heavy import provenance (bit rate, file size, dates, track type, protection status) lives in the **History** entry's `importMeta` — not on the Song document.

Data on Song.sources is refreshed each import. Historical source data is recoverable from History.

### Ownership

- **Owned**: at least one source is a local file (a codec other than the streaming marker, or a `file://` path).
- **Streaming-only**: has a streaming source and no local file.
- Query param: `ownership=owned|streaming`. A Snapshot defaults to `owned`, so published sites contain no cloud-only Songs.

### Starred

Three-state triage marker: `'starred'` (Apple Music loved), `'normal'` (default), `'disliked'`. Imported from Apple Music's Loved/Disliked booleans. Displayed in CompactSongTable as a star icon.

### artistTitleNormalized

Auto-computed from `artist` + `title` during pre-save. Used for matching during import (via `findMatchingSong`). Not overridable.

## Import

An import script reads metadata from an external source (Apple Music XML, Rekordbox XML, djay Pro CSV) and writes it to the database. Each import session pushes one History entry per song.

- **Matching**: Apple Music persistent ID first, then normalized artist + title + duration.
- **Clean Song**: imported editable values become current; `importedFromAppleMusicAt` advances.
- **Dirty Song**: editable single-value fields (`bpm`, `keyCamelot`, `rating`, `year`) keep their local values; `genres` and `grouping` still union-merge; `favorite` and `album` still come from Apple; provenance (`sources`, `appleMusicIds`, `duration`) still refreshes; `importedFromAppleMusicAt` does not advance.
- Imports never update `title` or `artist`.

## Manual edit

A user edits Song metadata through the in-app UI. Produces a History entry with `sourceType: 'manual'` and marks the Song dirty.

- **Fields**: straight overwrite, same as import — last write wins.
- **Precedence**: manual edits survive an import while the Song is dirty. Exporting is how local edits become the Apple Music values.
- **Resolution**: if the effective value is wrong, dig into History to replay or restore.

## Export (Apple Music)

Library → Apple Music. The write surface is **Bulk export to Apple Music** (`/bulk-export-to-apple-music`), linked from the Home header only. Per-Song and selection export controls and their endpoints are removed for now; they can be re-added on the same export service later.

- **Selection**: dirty Songs that have at least one Apple Music ID, oldest edit first.
- **Targets**: every `appleMusicIds` entry. Keeping all format copies (AIFF, mp3, streaming) consistent is the point of the app; writes are never limited to a canonical copy.
- **Payload**: `title`, `artist`, `genres` (comma-joined), `grouping` (comma-joined), `bpm`, `rating` (0–100), `year`, and the musical key in `comment`. `album` and `favorite` are not written. Empty values clear the Apple field (`""`, or `0` for numbers).
- **Verification**: after writing, the exporter reads the values back. A Song is exported only when every target is found, written and verified.
- **Guard**: `exportedToAppleMusicAt` is written only if `lastEditedAt` still matches the value captured before the write. An edit during the export leaves the Song dirty.
- **Sessions**: each `start` creates an `ExportSession` (counts, status, abort reason). One session at a time. Stale running sessions become `interrupted` on API start.
- **Errors**: persisted on the Song as `lastExportOutcome`, `lastExportErrorCode` and `lastExportErrorMessage` (`noAppleMusicId`, `trackNotFound`, `timeout`, `musicUnavailable`, `permissionDenied`, `writeFailed`, `verificationFailed`). Failed Songs stay dirty and are retried by the next start.
- **History marker**: a successful export adds the session ID to the captured History revision's `exportSessionIds`. The revision snapshot is the payload that was written, so repeated exports share one snapshot instead of duplicating it.
- **Delta**: current editable values versus the History revision at or before `max(importedFromAppleMusicAt, exportedToAppleMusicAt)`. When no baseline exists, the UI says so rather than claiming nothing changed.
- **Lock**: one Apple job at a time, shared with scheduled import (`~/.cratecaddy/apple-jobs.lock`).

### Field mapping

| Song field | AppleScript property | Notes |
|---|---|---|
| title | `name` | |
| artist | `artist` | |
| genres | `genre` | Join to comma-separated string (reverse of import split). |
| grouping | `grouping` | Join to comma-separated string. |
| bpm | `bpm` | Integer; `0` clears. |
| rating | `rating` | 0–100 scale (multiply internal 0–5 by 20); `0` clears. |
| year | `year` | Integer; `0` clears. |
| key | `comment` | Ad-hoc format `musicalKey=Fm` appended to existing comment. Existing `musicalKey=` segment is replaced; surrounding comment text is preserved. Single-letter notation (`Fm`, `G`, `C#m`). |

Not written: `album`, `favorite` (Apple-owned), `duration`, `sources`.

### Key round-trip

On import, parse the `Comments` field from Apple Music XML for the pattern `musicalKey=([A-G][b#]?(?:m|dim|aug|sus)?)`. If found, populate the Song's `keyCamelot` field (canonical Camelot index; see `musicalKey.ts`). This allows edits made in Crate Caddy to survive re-imports without data loss.

## Top-level source IDs

The Song document stores source-provider IDs as top-level optional fields for direct access by export scripts. For v1:

```
appleMusicId?: string  // Apple Music persistent ID
```

Multiple IDs for the same source type (e.g. one streaming + one local Apple Music track) are deferred.

## Snapshot

A point-in-time, filtered copy of the Library, emitted as static data for the static site. A Snapshot is Library data, not a site: the static site is a read-only build that displays one.

- Taken from CrateCaddy's own database — it does not cross a system boundary, so it is not an Export.
- **Filtered**: a Snapshot contains a chosen subset of the Library (default: songs grouped `DJing`), not necessarily all Songs.
- **Read-only use**: a Snapshot is displayed, never written. The static site that shows it has no edit, write-back or history capability.
- **Provenance**: a Snapshot records when it was taken and the app version that produced it, so staleness is visible.
- **Identity**: Songs keep their `_id`, so Song links are stable across Snapshots.

## Static site

The read-only, offline-capable build of CrateCaddy that displays a Snapshot. It is published to GitHub Pages and contains no write surface. It is not itself a Snapshot — it shows one, and its footer names which.

## Edit mode UI

### Entry

Toggle button in the header bar (current FilterBar "ED" button). Keyboard shortcut `e` to toggle. On all song-list screens: Home, GenreDetail, Artist. Not on Song detail page (v1).

### Layout

Split pane: compact song list (left, ~40%) + edit form (right, ~60%). Components:

| Mode | Component | Description |
|---|---|---|
| View | `SongTable` | Current table (sources, artist, title, bpm, key, rating, genres) |
| Edit | `CompactSongTable` | Narrow table — shares SongTable row styles, only artist + title columns visible |
| Edit | `SongEditForm` | Full edit form for selected song |

`CompactSongTable` uses the same `<table>` element and row classes as `SongTable`. Only Artist and Title columns are rendered. Sources, Genres, Rating, BPM, Key columns are omitted. Selected row gets a highlight.

### Edit form layout

Flexbox wrap with gap. Fields grouped by row:

| Row | Fields | Type |
|-----|--------|------|
| 1 | Artist, Title | Text fields (MUI TextField) |
| 2 | Grouping, BPM, Key (root dropdown + ♯ toggle + m toggle), Year | Toggle chips, number inputs, dropdown+toggles |
| 3 | Set, Stage, NZ | Dropdowns, toggle chip |
| 4 | Styles | Autosuggest (free-solo, chips, popular-first) |
| 5 | (removed) | Favorite is Apple-owned; write-back is the bulk export page |

### Field styling (MUI theme)

All fields use MUI components themed via `createTheme`:
- Flat, subtle box with pale background (`#f5f5f5`), very small border-radius
- Label: subtle small, uppercase, above top left, same color as field
- "Required" fields (Set/Stage/Styles when grouping contains DJing): bold labels + subtle highlight/underline on input when empty
- Guidance is visual only — no block on save

### Genre decomposition (edit time only)

On form open, parse `song.genres` flat array into sub-fields:

- Known stage token (`Warmup`/`Peak`/`Later`) → stage field
- Known set token (`Deep`/`BAM`/`Ambient`) → set field
- Token `NZ` → location checkbox
- Everything else → styles array

"Ambient" is both a Set and a Listening style. Set token takes priority during decomposition.

### Genre reassembly (on save)

Order: `styles (alphabetically), ?NZ, set, stage`

Strip empty/falsy values. Example output: `Minimal, Dub Techno, NZ, Warmup, Deep`.

### Styles autosuggest

MUI Autocomplete with `freeSolo`, `multiple` (chip mode). Suggestion source: all unique genre tokens from DB minus known org tags (stage/set values, "NZ"). Sorted by usage frequency (most popular first).

When grouping contains Listening, show subtle hint below: "Common: Jazz, Funk, Classical, Contemporary, Electronic, Dance, Hip Hop, Pop, Rock, Country, Indie, Ambient".

### Grouping picker

Toggle button group: `[DJing] [Listening]`. At least one always active. Each toggles independently. Maps to `grouping: string[]` on Song.

### Key field

MUI Select (root notes): `C, C#, D, D#, E, F, F#, G, G#, A, A#, B`.
Toggle button for sharp (`♯`). Toggle button for minor (`m`).
Sharp replaces natural root with `#` variant. Minor appends `m`.
Output: e.g. `"F#m"`, `"G"`, `"Dm"`.

When empty, omit from export to Apple Music.

### Location (NZ)

Single toggle chip. When active, inserts `"NZ"` into genres array at the `location` position. No other locations get special UI — they appear in the styles bucket.

### Save model

Auto-save on any state change via debounced `useEffect` watching all form fields. 800ms debounce — collects pending field changes into a single `PUT /api/songs/:id/metadata`. Unmount flush via `latestRef` + `mutateRef` guarantees save before component unmounts (song switch/key-based remount). Prevent empty title/artist (revert to previous value on blur).

No manual save calls in click/blur/key handlers — all state changes flow through the debounced effect. No stale closures, no double saves.

### Tracking

Edit mode tracks songs by `_id`, not array index. `useEditMode` exposes `selectedId: string | null`. `EditLayout` handles arrow-key navigation internally via `findIndex`. On entering edit mode, the first song in the list is auto-selected (handled by `EditLayout`).

### Sort (non-edit view only)

Sortable columns on `SongTable` (click header, asc↔desc toggle): Artist, Title, BPM, Key, Rating.
Default: `rating: -1` (highest first). No clear mechanism.
No sort during edit mode — sort is set before entering edit.

### Keyboard shortcuts

Global (no field focused):

| Key | Action |
|-----|--------|
| `↑`/`↓` | Navigate songs |
| `1`–`5` | Set rating |
| `d` | Toggle DJing grouping |
| `l` | Toggle Listening grouping |
| `t` | Focus title |
| `a` | Focus artist |
| `g` | Focus styles autosuggest |
| `b` | Focus BPM |
| `y` | Focus year |
| `r` | Focus rating |

Key field (when focused):

| Key | Action |
|-----|--------|
| `Shift+A`–`Shift+G` | Set root note |
| `+` (`Shift+=`) | Toggle sharp |
| `m` | Toggle minor |

## Genres — structured editing

The `genres` field on Song remains a flat `string[]` for storage, filtering, and Apple Music round-trip. The edit UI decomposes and reassembles it into purpose-specific sub-fields. See **Edit mode UI > Genre decomposition** and **Genre reassembly** above for the canonical specification.

## Grouping edit UI

See **Edit mode UI > Grouping picker** above.

## Genre standardisation (future)

Genres serve dual purpose (classification + energy-level tags like "Warmup | Peak | Later"). These structural tags should be rendered last in the genres array. Details deferred — separate edit UI fields per purpose may resolve this more cleanly.

## History entry schema

```
{
  songId: ObjectId,       // ref: Song
  dateEdited: Date,
  sourceType: 'applemusic' | 'rekordbox' | 'djaypro' | 'manual' | 'export',
  entryType: 'create' | 'update',
  snapshot: {
    title, artist,
    genres, grouping,
    bpm, keyCamelot, rating, year, favorite
  },
  importMeta?: { ... },   // per-source provenance (heavy)
  exportSessionIds: ObjectId[]  // sessions that exported this revision
}
```

- `dateEdited`: semantic timestamp of the write.
- `snapshot`: all editable fields plus `favorite`. Duration and album are on the Song doc but not editable.
- `importMeta`: heavy provenance data from imports. Not present for manual edits.
- **Append-only**: History entries are never mutated in place. Identical snapshots are skipped; otherwise a new revision is created. The post-save hook on Song owns creation, so `createSong`, `updateSong`, import and manual edits all produce revisions.
- `exportSessionIds`: multikey-indexed markers for successful exports of this revision. Repeated exports add session IDs, not snapshots. `sourceType: 'export'` is reserved but exports themselves are markers, not separate entries.
- History UI renders **inline per-entry diff** plus an “exported to Apple Music” badge listing session times.

Index: `{ songId: 1, dateEdited: -1 }`.

## Source types

`'applemusic' | 'rekordbox' | 'djaypro' | 'manual'`

`'manual'` is reserved for in-app user edits. All others are import sources.

## Bulk edit

Deferred — not in scope for this pass. Single-song edit robustness first.
