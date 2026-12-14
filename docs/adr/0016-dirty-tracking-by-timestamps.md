# Dirty tracking by timestamps, not a stored flag

A Song is **dirty** when a local edit has not been exported to Apple Music. That state is derived from three timestamps on Song:

- `lastEditedAt` — last change to an editable field
- `importedFromAppleMusicAt` — last import that took editable values from Apple Music
- `exportedToAppleMusicAt` — last complete, verified export to every Apple Music copy

```
dirty = lastEditedAt > max(importedFromAppleMusicAt, exportedToAppleMusicAt)
```

There is no `pendingExport` boolean and no stored copy of the last synced values. The timestamps answer the question directly, and the dirty query is a standard Mongo `$expr` over 21k Songs. The last synced revision for the delta view comes from History, not from a duplicate snapshot.

Rejected: a persisted flag, because every write path must remember to maintain it and it can drift from reality. Rejected: comparing `updatedAt`, because every save (including import provenance and export state) bumps it. Rejected: storing `lastSyncedSnapshot` on Song, because History already holds revisions; the extra copy would be a second source of truth.

Consequences:

- The model hook stamps `lastEditedAt`; callers cannot forget.
- Imports must not advance `importedFromAppleMusicAt` when they preserve local edits.
- Export must set `exportedToAppleMusicAt` only after a complete, verified write.
- Deleting timestamps or writing them by hand breaks dirtiness; use the service paths.
