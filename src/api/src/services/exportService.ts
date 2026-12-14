import { Song, ISong } from '../models/Song.js';
import { HistoryEntry } from '../models/History.js';
import { ExportSession, IExportSession } from '../models/ExportSession.js';
import { dirtyFilter, exportableFilter, lastAppleMusicMatchAt } from '../helpers/dirty.js';
import {
  acquireAppleJobLock,
  AppleJobLockError,
  readAppleJobLock,
  releaseAppleJobLock,
} from '../helpers/jobLock.js';
import { EDITABLE_FIELDS, findRevisionAtOrBefore } from './historyService.js';
import { exportSongToAppleMusic, preflightAppleMusic } from './appleMusicExport.js';

export interface ExportDelta {
  field: string;
  from: unknown;
  to: unknown;
}

export interface PendingExportSong {
  song: Record<string, unknown>;
  delta: ExportDelta[];
  /** Null when no import/export has yet established what Apple last saw. */
  baselineAt: Date | null;
}

type ExportErrorCode =
  | 'noAppleMusicId'
  | 'trackNotFound'
  | 'timeout'
  | 'musicUnavailable'
  | 'permissionDenied'
  | 'writeFailed'
  | 'verificationFailed';

let activeSessionId: string | null = null;
let stopRequested = false;

function outcomeFromResult(result: Awaited<ReturnType<typeof exportSongToAppleMusic>>): {
  code: ExportErrorCode;
  message: string;
} {
  if (result.errorCode === 'permissionDenied') {
    return { code: 'permissionDenied', message: result.message };
  }
  if (result.errorCode === 'timeout') {
    return { code: 'timeout', message: result.message };
  }
  if (result.errorCode === 'musicUnavailable') {
    return { code: 'musicUnavailable', message: result.message };
  }

  const failed = result.targets.filter((target) => target.status !== 'ok');
  if (failed.some((target) => target.status === 'verificationFailed')) {
    return { code: 'verificationFailed', message: result.message };
  }
  if (failed.some((target) => target.status === 'trackNotFound')) {
    return { code: 'trackNotFound', message: result.message };
  }
  return { code: 'writeFailed', message: result.message };
}

function isEnvironmentFailure(code: ExportErrorCode): boolean {
  return code === 'musicUnavailable' || code === 'permissionDenied';
}

async function runSession(session: IExportSession, songIds: string[]): Promise<void> {
  let aborted = false;
  let abortCode: string | undefined;
  let abortMessage: string | undefined;

  try {
    const preflight = await preflightAppleMusic();
    if (!preflight.ok) {
      aborted = true;
      abortCode = preflight.errorCode ?? 'musicUnavailable';
      abortMessage = preflight.message;
      return;
    }

    for (const songId of songIds) {
      if (stopRequested) break;

      const song = await Song.findById(songId);
      if (!song) {
        await ExportSession.updateOne(
          { _id: session._id },
          { $inc: { attemptedCount: 1, skippedCount: 1 } },
        );
        continue;
      }

      if (!(song.appleMusicIds?.length)) {
        await ExportSession.updateOne(
          { _id: session._id },
          { $inc: { attemptedCount: 1, skippedCount: 1 } },
        );
        continue;
      }

      await ExportSession.updateOne(
        { _id: session._id },
        { $set: { currentSongId: song._id } },
      );

      const revision = await HistoryEntry.findOne({ songId: song._id })
        .sort({ dateEdited: -1 });
      const capturedEditedAt = song.lastEditedAt;
      const attemptedAt = new Date();

      const result = await exportSongToAppleMusic(song);

      if (result.success) {
        if (!revision || !capturedEditedAt) {
          const message = 'No history revision for a dirty Song';
          console.error(`[export] invariant violation for ${song._id}: ${message}`);
          await Song.updateOne(
            { _id: song._id },
            {
              $set: {
                lastExportAttemptAt: attemptedAt,
                lastExportSessionId: session._id,
                lastExportOutcome: 'failed',
                lastExportErrorCode: 'writeFailed',
                lastExportErrorMessage: message,
              },
            },
          );
          await ExportSession.updateOne(
            { _id: session._id },
            { $inc: { attemptedCount: 1, failedCount: 1 } },
          );
          continue;
        }

        await HistoryEntry.updateOne(
          { _id: revision._id },
          { $addToSet: { exportSessionIds: session._id } },
        );

        await Song.updateOne(
          { _id: song._id, lastEditedAt: capturedEditedAt },
          {
            $set: {
              exportedToAppleMusicAt: attemptedAt,
              lastExportAttemptAt: attemptedAt,
              lastExportSessionId: session._id,
              lastExportOutcome: 'ok',
            },
            $unset: {
              lastExportErrorCode: '',
              lastExportErrorMessage: '',
            },
          },
        );

        await ExportSession.updateOne(
          { _id: session._id },
          { $inc: { attemptedCount: 1, okCount: 1 } },
        );
        continue;
      }

      const { code, message } = outcomeFromResult(result);
      await Song.updateOne(
        { _id: song._id },
        {
          $set: {
            lastExportAttemptAt: attemptedAt,
            lastExportSessionId: session._id,
            lastExportOutcome: 'failed',
            lastExportErrorCode: code,
            lastExportErrorMessage: message,
          },
        },
      );
      await ExportSession.updateOne(
        { _id: session._id },
        { $inc: { attemptedCount: 1, failedCount: 1 } },
      );

      if (isEnvironmentFailure(code)) {
        aborted = true;
        abortCode = code;
        abortMessage = message;
        break;
      }
    }
  } catch (error) {
    console.error('[export] session failed:', error);
    aborted = true;
    abortCode = 'writeFailed';
    abortMessage = error instanceof Error ? error.message : 'Unknown export error';
  } finally {
    const finalStatus = aborted
      ? 'failed'
      : stopRequested
        ? 'stopped'
        : 'completed';

    await ExportSession.updateOne(
      { _id: session._id },
      {
        $set: {
          status: finalStatus,
          finishedAt: new Date(),
          ...(abortCode ? { abortCode } : {}),
          ...(abortMessage ? { abortMessage } : {}),
        },
        $unset: { currentSongId: '' },
      },
    );

    activeSessionId = null;
    stopRequested = false;
    await releaseAppleJobLock();
  }
}

export class ExportService {
  async recoverInterruptedSessions(): Promise<void> {
    await ExportSession.updateMany(
      { status: 'running' },
      { $set: { status: 'interrupted', finishedAt: new Date() } },
    );
  }

  async start(): Promise<{ started: boolean; session: IExportSession | null }> {
    if (activeSessionId) {
      return { started: false, session: await ExportSession.findById(activeSessionId) };
    }

    const stray = await ExportSession.findOne({ status: 'running' }).sort({ startedAt: -1 });
    if (stray) {
      return { started: false, session: stray };
    }

    const songIds = (await Song.find(exportableFilter()).sort({ lastEditedAt: 1 }).select('_id').lean())
      .map((song) => String(song._id));

    if (songIds.length === 0) {
      const empty = await ExportSession.create({
        kind: 'bulk',
        status: 'completed',
        startedAt: new Date(),
        finishedAt: new Date(),
        plannedCount: 0,
      });
      return { started: false, session: empty };
    }

    await acquireAppleJobLock('export');

    let session: IExportSession;
    try {
      session = await ExportSession.create({
        kind: 'bulk',
        status: 'running',
        startedAt: new Date(),
        plannedCount: songIds.length,
      });
    } catch (error) {
      await releaseAppleJobLock();
      throw error;
    }

    activeSessionId = String(session._id);
    stopRequested = false;
    void runSession(session, songIds);
    return { started: true, session };
  }

  async stop(): Promise<IExportSession | null> {
    if (!activeSessionId) return null;
    stopRequested = true;
    await ExportSession.updateOne(
      { _id: activeSessionId },
      { $set: { stopRequested: true } },
    );
    return ExportSession.findById(activeSessionId);
  }

  async getStatus(): Promise<Record<string, unknown>> {
    const active = activeSessionId
      ? await ExportSession.findById(activeSessionId)
      : await ExportSession.findOne({ status: 'running' }).sort({ startedAt: -1 });

    const [lastSessions, pendingCount, unexportableCount, lock] = await Promise.all([
      ExportSession.find().sort({ startedAt: -1 }).limit(20),
      Song.countDocuments(exportableFilter()),
      Song.countDocuments({
        $and: [
          dirtyFilter(),
          { $or: [{ appleMusicIds: { $exists: false } }, { appleMusicIds: { $size: 0 } }] },
        ],
      }),
      readAppleJobLock(),
    ]);

    return {
      state: active ? 'running' : 'idle',
      session: active,
      lastSessions,
      pendingCount,
      unexportableCount,
      lock,
    };
  }

  async listSessions(page: number, limit: number): Promise<{
    data: IExportSession[];
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  }> {
    const [data, total] = await Promise.all([
      ExportSession.find().sort({ startedAt: -1 }).skip((page - 1) * limit).limit(limit),
      ExportSession.countDocuments(),
    ]);
    return { data, page, limit, total, totalPages: Math.ceil(total / limit) };
  }

  async getSession(id: string): Promise<Record<string, unknown> | null> {
    const session = await ExportSession.findById(id);
    if (!session) return null;

    const [written, failed] = await Promise.all([
      HistoryEntry.find({ exportSessionIds: session._id }).sort({ dateEdited: -1 }),
      Song.find({ lastExportSessionId: session._id, lastExportOutcome: 'failed' }),
    ]);

    const writtenSongs = await Song.find({ _id: { $in: written.map((entry) => entry.songId) } });
    const writtenSongById = new Map(writtenSongs.map((song) => [String(song._id), song]));

    return {
      session,
      written: written.map((entry) => ({
        songId: entry.songId,
        dateEdited: entry.dateEdited,
        snapshot: entry.snapshot,
        copies: this.copiesFor(writtenSongById.get(String(entry.songId))),
      })),
      failed: failed.map((song) => ({
        songId: song._id,
        title: song.title,
        artist: song.artist,
        errorCode: song.lastExportErrorCode,
        errorMessage: song.lastExportErrorMessage,
        attemptedAt: song.lastExportAttemptAt,
        copies: this.copiesFor(song),
      })),
    };
  }

  async listPending(page: number, limit: number): Promise<{
    data: PendingExportSong[];
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  }> {
    const filter = exportableFilter();
    const [songs, total] = await Promise.all([
      Song.find(filter).sort({ lastEditedAt: 1 }).skip((page - 1) * limit).limit(limit),
      Song.countDocuments(filter),
    ]);

    const data = await Promise.all(
      songs.map(async (song) => ({
        song: this.shapeSong(song),
        ...(await this.computeDelta(song)),
      })),
    );

    return { data, page, limit, total, totalPages: Math.ceil(total / limit) };
  }

  private shapeSong(song: ISong): Record<string, unknown> {
    return {
      _id: song._id,
      title: song.title,
      artist: song.artist,
      album: song.album,
      genres: song.genres,
      grouping: song.grouping,
      bpm: song.bpm,
      keyCamelot: song.keyCamelot,
      rating: song.rating,
      year: song.year,
      favorite: song.favorite,
      appleMusicIds: song.appleMusicIds,
      copies: this.copiesFor(song),
      sources: (song.sources || []).map((source) => ({
        sourceType: source.sourceType,
        format: source.format,
        appleMusicId: source.appleMusicId,
        filePath: source.filePath,
      })),
      lastEditedAt: song.lastEditedAt,
      importedFromAppleMusicAt: song.importedFromAppleMusicAt,
      exportedToAppleMusicAt: song.exportedToAppleMusicAt,
      lastExportAttemptAt: song.lastExportAttemptAt,
      lastExportOutcome: song.lastExportOutcome,
      lastExportSessionId: song.lastExportSessionId,
      lastExportErrorCode: song.lastExportErrorCode,
      lastExportErrorMessage: song.lastExportErrorMessage,
    };
  }

  private copiesFor(song: ISong | undefined): { appleMusicId: string; format?: string }[] {
    if (!song) return [];
    const formats = new Map(
      (song.sources || [])
        .filter((source) => source.appleMusicId)
        .map((source) => [source.appleMusicId as string, source.format]),
    );
    return (song.appleMusicIds || []).map((appleMusicId) => ({
      appleMusicId,
      ...(formats.get(appleMusicId) ? { format: formats.get(appleMusicId) } : {}),
    }));
  }

  private async computeDelta(song: ISong): Promise<{
    delta: ExportDelta[];
    baselineAt: Date | null;
  }> {
    const baselineAt = lastAppleMusicMatchAt(song);
    if (!baselineAt) return { delta: [], baselineAt: null };

    const revision = await findRevisionAtOrBefore(String(song._id), baselineAt);
    if (!revision) return { delta: [], baselineAt };

    const delta: ExportDelta[] = [];
    for (const field of EDITABLE_FIELDS) {
      const from = (revision.snapshot as unknown as Record<string, unknown>)[field] ?? null;
      const to = (song as unknown as Record<string, unknown>)[field] ?? null;
      if (JSON.stringify(from) !== JSON.stringify(to)) {
        delta.push({ field, from, to });
      }
    }
    return { delta, baselineAt };
  }
}

export const exportService = new ExportService();
export { AppleJobLockError };
