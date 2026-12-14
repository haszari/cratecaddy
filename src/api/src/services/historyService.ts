import { Types } from 'mongoose';
import { HistoryEntry, IHistorySnapshot, IHistoryEntry } from '../models/History.js';
import type { ISong } from '../models/Song.js';

/** Fields a user can edit in CrateCaddy. Changing one makes a Song dirty. */
export const EDITABLE_FIELDS = [
  'title',
  'artist',
  'genres',
  'grouping',
  'bpm',
  'keyCamelot',
  'rating',
  'year',
] as const;

/** Fields recorded in a History revision. Favourite is Apple-owned but audited. */
export const HISTORY_FIELDS = [...EDITABLE_FIELDS, 'favorite'] as const;

export type HistorySourceType = IHistoryEntry['sourceType'];

export interface HistoryContext {
  sourceType?: HistorySourceType;
  importMeta?: Record<string, unknown>;
  dateEdited?: Date;
  /** Import writes that take editable values from Apple Music must not look like local edits. */
  skipLastEditedAt?: boolean;
}

export function snapshotFromSong(song: ISong): IHistorySnapshot {
  return {
    title: song.title,
    artist: song.artist,
    genres: song.genres,
    grouping: song.grouping,
    bpm: song.bpm,
    keyCamelot: song.keyCamelot,
    rating: song.rating,
    year: song.year,
    favorite: song.favorite,
  };
}

export async function recordHistoryEntry(
  songId: Types.ObjectId,
  snapshot: IHistorySnapshot,
  context: HistoryContext = {},
): Promise<void> {
  const lastEntry = await HistoryEntry.findOne({ songId }).sort({ dateEdited: -1 });

  if (lastEntry) {
    const unchanged = HISTORY_FIELDS.every(
      (field) => JSON.stringify(lastEntry.snapshot[field]) === JSON.stringify(snapshot[field]),
    );
    if (unchanged) return;
  }

  await HistoryEntry.create({
    songId,
    dateEdited: context.dateEdited ?? new Date(),
    sourceType: context.sourceType ?? 'manual',
    entryType: lastEntry ? 'update' : 'create',
    snapshot,
    ...(context.importMeta ? { importMeta: context.importMeta } : {}),
  });
}

/** The revision that represents a Song at or before a given time. */
export async function findRevisionAtOrBefore(songId: string, at: Date): Promise<IHistoryEntry | null> {
  return HistoryEntry.findOne({ songId, dateEdited: { $lte: at } }).sort({ dateEdited: -1 });
}
