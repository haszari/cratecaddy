# History is append-only and export markers reference revisions

History records every write to a Song as a full snapshot of its editable fields. It is **append-only**: identical snapshots are skipped, but an existing entry is never mutated in place. The old five-minute “same source, update the last entry” merge was removed because it rewrote a snapshot that an export marker could already point at.

Exports do not need their own snapshots. A successful export adds the session ID to the captured revision's `exportSessionIds`. The revision snapshot is the payload that was written, so repeated exports of one revision share it. `sourceType: 'export'` is reserved for future export entries; the current marker is the session ID list.

History creation lives in a Song `post('save')` hook, not in individual services. `createSong`, `updateSong`, imports and manual edits all produce revisions; sync-only updates do not. This closes the paths that previously bypassed History.

Rejected: a separate export-event collection, because it duplicates the revision snapshot and splits the per-Song timeline. Rejected: per-export snapshot copies, because they bloat the database for unchanged revisions. Rejected: keeping the in-place merge, because it makes any reference to an entry unsafe.

Consequences:

- The latest History revision always represents the Song's editable values.
- Compaction of debounced edits is a separate problem; appending first is correct.
- An edit during an export leaves the marker on the old revision and the Song dirty.
