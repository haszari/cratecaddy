import type { FilterQuery } from 'mongoose';
import type { ISong } from '../models/Song.js';

export type DirtyFields = Pick<ISong, 'lastEditedAt' | 'importedFromAppleMusicAt' | 'exportedToAppleMusicAt'>;

export function lastAppleMusicMatchAt(song: DirtyFields): Date | null {
  const times = [song.importedFromAppleMusicAt, song.exportedToAppleMusicAt]
    .filter((date): date is Date => date instanceof Date)
    .map((date) => date.getTime());
  if (times.length === 0) return null;
  return new Date(Math.max(...times));
}

/**
 * A Song is dirty when it has a local edit newer than the last time its
 * editable values were known to match Apple Music (import or export).
 */
export function isDirty(song: DirtyFields): boolean {
  if (!(song.lastEditedAt instanceof Date)) return false;
  const syncedAt = lastAppleMusicMatchAt(song);
  return syncedAt === null || song.lastEditedAt.getTime() > syncedAt.getTime();
}

/** Mongo equivalent of isDirty, for list and count queries. */
export function dirtyFilter(): FilterQuery<ISong> {
  return {
    $expr: {
      $gt: [
        { $ifNull: ['$lastEditedAt', new Date(0)] },
        {
          $max: [
            { $ifNull: ['$importedFromAppleMusicAt', new Date(0)] },
            { $ifNull: ['$exportedToAppleMusicAt', new Date(0)] },
          ],
        },
      ],
    },
  };
}

/** Dirty Songs that can actually be exported: they have an Apple Music ID. */
export function exportableFilter(): FilterQuery<ISong> {
  return {
    $and: [
      dirtyFilter(),
      { appleMusicIds: { $exists: true, $ne: [] } },
    ],
  } as FilterQuery<ISong>;
}
