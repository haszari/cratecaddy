import { execFile } from 'child_process';
import { ISong } from '../models/Song.js';
import { camelotToMusicalKey } from '../helpers/musicalKey.js';

export type ExportTargetStatus = 'ok' | 'trackNotFound' | 'writeFailed' | 'verificationFailed';

export interface ExportTargetResult {
  appleMusicId: string;
  status: ExportTargetStatus;
  code?: string;
}

export interface ExportSongResult {
  success: boolean;
  message: string;
  targets: ExportTargetResult[];
  errorCode?: 'timeout' | 'musicUnavailable' | 'permissionDenied';
}

const TIMEOUT_MS = 30_000;

/**
 * Static on purpose. Values are passed through argv, never interpolated into
 * the script, so titles/artists with quotes, backslashes or newlines cannot
 * break the AppleScript or the shell.
 *
 * argv:
 *   1 target persistent IDs joined by linefeed
 *   2 title, 3 artist, 4 genre, 5 grouping
 *   6 bpm, 7 rating, 8 year, 9 musical key, 10 AIFF flag
 *
 * stdout: one line per target: id<TAB>status<TAB>errorCode
 */
const EXPORT_SCRIPT = `
on run argv
  set idText to item 1 of argv
  set AppleScript's text item delimiters to linefeed
  set targetIds to text items of idText
  set AppleScript's text item delimiters to ""

  set newTitle to item 2 of argv
  set newArtist to item 3 of argv
  set newGenre to item 4 of argv
  set newGrouping to item 5 of argv
  set newBpm to (item 6 of argv) as integer
  set newRating to (item 7 of argv) as integer
  set newYear to (item 8 of argv) as integer
  set newKey to item 9 of argv
  set isAiff to ((item 10 of argv) is "1")

  set results to {}
  tell application "Music"
    repeat with pidRef in targetIds
      set pidText to contents of pidRef
      set statusText to "ok"
      set codeText to ""
      set t to missing value

      try
        set t to (first track of library playlist 1 whose persistent ID is pidText)
      on error errMsg number errNum
        set statusText to "trackNotFound"
        set codeText to (errNum as string)
      end try

      if statusText is "ok" then
        try
          set name of t to newTitle
          set artist of t to newArtist
          set genre of t to newGenre
          set grouping of t to newGrouping
          set bpm of t to newBpm
          set rating of t to newRating
          set year of t to newYear

          -- Remove only the musicalKey= segment; preserve the rest of the comment.
          set currentComment to comment of t
          set AppleScript's text item delimiters to "musicalKey="
          set commentParts to text items of currentComment
          set AppleScript's text item delimiters to ""
          if (count of commentParts) > 1 then
            set beforeKey to item 1 of commentParts
            set afterKeyText to item 2 of commentParts
            set AppleScript's text item delimiters to space
            set afterKeyWords to text items of afterKeyText
            set AppleScript's text item delimiters to ""
            if (count of afterKeyWords) > 1 then
              set afterKey to (items 2 thru -1 of afterKeyWords) as text
            else
              set afterKey to ""
            end if
            set cleanComment to beforeKey & afterKey
          else
            set cleanComment to currentComment
          end if

          if (count of cleanComment) > 0 then
            if cleanComment ends with space then
              set cleanComment to text 1 thru -2 of cleanComment
            end if
          end if

          if isAiff then
            if cleanComment does not start with "AIFF" then
              if cleanComment is "" then
                set cleanComment to "AIFF"
              else
                set cleanComment to "AIFF " & cleanComment
              end if
            end if
          end if

          if newKey is not "" then
            if cleanComment is "" then
              set cleanComment to "musicalKey=" & newKey
            else
              set cleanComment to cleanComment & " musicalKey=" & newKey
            end if
          end if
          set comment of t to cleanComment

          if (name of t as text) is not newTitle then set statusText to "verificationFailed"
          if (artist of t as text) is not newArtist then set statusText to "verificationFailed"
          if (genre of t as text) is not newGenre then set statusText to "verificationFailed"
          if (grouping of t as text) is not newGrouping then set statusText to "verificationFailed"
          if (bpm of t as integer) is not newBpm then set statusText to "verificationFailed"
          if (rating of t as integer) is not newRating then set statusText to "verificationFailed"
          if (year of t as integer) is not newYear then set statusText to "verificationFailed"
          if (comment of t as text) is not cleanComment then set statusText to "verificationFailed"
        on error errMsg number errNum
          set statusText to "writeFailed"
          set codeText to (errNum as string)
        end try
      end if

      set AppleScript's text item delimiters to tab
      set end of results to {pidText, statusText, codeText} as text
      set AppleScript's text item delimiters to ""
    end repeat
  end tell

  set AppleScript's text item delimiters to linefeed
  set output to results as text
  set AppleScript's text item delimiters to ""
  return output
end run
`;

export async function preflightAppleMusic(): Promise<{
  ok: boolean;
  errorCode?: 'musicUnavailable' | 'permissionDenied';
  message?: string;
}> {
  return new Promise((resolve) => {
    execFile(
      '/usr/bin/osascript',
      ['-e', 'tell application "Music" to get version'],
      { timeout: 10_000 },
      (error, _stdout, stderr) => {
        if (!error) {
          resolve({ ok: true });
          return;
        }
        const detail = `${error.message} ${stderr ?? ''}`;
        const permissionDenied = /not authori[sz]ed|-1743/i.test(detail);
        resolve({
          ok: false,
          errorCode: permissionDenied ? 'permissionDenied' : 'musicUnavailable',
          message: permissionDenied
            ? 'CrateCaddy is not allowed to control Music. Grant Automation access in System Settings.'
            : 'The Music app did not respond.',
        });
      },
    );
  });
}

function runScript(args: string[]): Promise<{
  ok: boolean;
  stdout: string;
  error?: string;
  errorCode?: 'timeout' | 'musicUnavailable' | 'permissionDenied';
}> {
  return new Promise((resolve) => {
    execFile(
      '/usr/bin/osascript',
      ['-e', EXPORT_SCRIPT, ...args],
      { timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const timedOut = (error as NodeJS.ErrnoException & { killed?: boolean }).killed;
          const detail = `${error.message} ${stderr ?? ''}`;
          const permissionDenied = /not authori[sz]ed|-1743/i.test(detail);
          resolve({
            ok: false,
            stdout: stdout?.trim() ?? '',
            error: timedOut ? 'Timed out after 30s' : error.message,
            errorCode: timedOut ? 'timeout' : permissionDenied ? 'permissionDenied' : 'musicUnavailable',
          });
          return;
        }
        resolve({ ok: true, stdout: stdout.trim() });
      },
    );
  });
}

function parseTargets(stdout: string, expectedIds: string[]): ExportTargetResult[] {
  const byId = new Map<string, ExportTargetResult>();
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    const [appleMusicId, status, code] = line.split('\t');
    if (!appleMusicId) continue;
    byId.set(appleMusicId, {
      appleMusicId,
      status: (status as ExportTargetStatus) ?? 'writeFailed',
      ...(code ? { code } : {}),
    });
  }
  return expectedIds.map((appleMusicId) => (
    byId.get(appleMusicId) ?? { appleMusicId, status: 'writeFailed', code: 'noResult' }
  ));
}

function targetMessage(target: ExportTargetResult): string {
  switch (target.status) {
    case 'trackNotFound':
      return 'track not found';
    case 'verificationFailed':
      return 'values did not verify';
    case 'writeFailed':
      return target.code ? `write failed (${target.code})` : 'write failed';
    default:
      return 'ok';
  }
}

export async function exportSongToAppleMusic(song: ISong): Promise<ExportSongResult> {
  const targetIds = [...new Set((song.appleMusicIds || []).filter(Boolean))];
  if (targetIds.length === 0) {
    return { success: false, message: 'No Apple Music IDs', targets: [] };
  }

  const genre = (song.genres || []).join(', ');
  const grouping = (song.grouping || []).join(', ');
  const bpm = song.bpm === undefined || song.bpm === null ? 0 : Math.round(song.bpm);
  const rating = song.rating === undefined || song.rating === null ? 0 : Math.round(song.rating * 20);
  const year = song.year === undefined || song.year === null ? 0 : Math.round(song.year);
  const musicalKey = song.keyCamelot === undefined || song.keyCamelot === null
    ? ''
    : camelotToMusicalKey(song.keyCamelot);
  const isAiff = song.sources?.some((source) => source.format === 'aiff') ?? false;

  const run = await runScript([
    targetIds.join('\n'),
    song.title ?? '',
    song.artist ?? '',
    genre,
    grouping,
    String(bpm),
    String(rating),
    String(year),
    musicalKey,
    isAiff ? '1' : '0',
  ]);

  if (!run.ok) {
    return {
      success: false,
      message: run.error ?? 'Apple Music did not respond',
      errorCode: run.errorCode,
      targets: targetIds.map((appleMusicId) => ({ appleMusicId, status: 'writeFailed' })),
    };
  }

  const targets = parseTargets(run.stdout, targetIds);
  const failed = targets.filter((target) => target.status !== 'ok');
  const success = failed.length === 0;

  return {
    success,
    targets,
    message: success
      ? `Exported to ${targets.length} track${targets.length === 1 ? '' : 's'}`
      : `Exported to ${targets.length - failed.length}/${targets.length} tracks. Failed: ${
        failed.map((target) => `${target.appleMusicId} (${targetMessage(target)})`).join(', ')
      }`,
  };
}
