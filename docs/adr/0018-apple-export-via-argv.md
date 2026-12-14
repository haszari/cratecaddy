# Apple Music export uses a static AppleScript fed by argv

The exporter runs one static AppleScript through `osascript`. Every value (Song metadata, target persistent IDs, musical key) is passed as an argument; nothing is interpolated into the script, and no shell is involved. The script writes every field every time, so clearing works (`""` for strings, `0` for `bpm`/`rating`/`year`), returns one result per target, and reads the values back to verify them.

Rejected: interpolating values into AppleScript source, which was the source of the escaping and quoting bugs in the old writer. Rejected: GUI-scripting Music's “Export Library…” menu, because it needs Accessibility permission, steals focus and breaks when the menu changes. Rejected: reading Music's auto-maintained `Library.xml`, because its refresh is not guaranteed.

For the library export used by scheduled import, Music's own AppleScript `export` command is used, also with the output path passed through argv. That is a read of the Library, not a write.

Consequences:

- A Song is exported only if every Apple Music target is found, written and verified.
- Every `appleMusicIds` copy is written; format copies are kept in sync on purpose.
- Album and favourite are not written. Favourite is Apple-owned; album is not editable.
- Failures are persisted per Song with a reason, so the next export knows what to retry.
- One Apple job at a time, guarded by a lock shared with scheduled import.
