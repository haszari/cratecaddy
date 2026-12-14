import { Request, Response } from 'express';
import { songService, normalizeGenres } from '../services/songService.js';
import {
  ApiFilterParams,
  ApiPaginationParams,
  FILTER_PARAM_KEYS,
  PAGINATION_PARAM_KEYS,
} from '../helpers/apiParams.js';
import { IHistorySnapshot } from '../models/History.js';
import { ISong } from '../models/Song.js';
import { ExportSession } from '../models/ExportSession.js';

function extractFilterParams(query: Record<string, unknown>): ApiFilterParams {
  const filters: ApiFilterParams = {};
  for (const key of FILTER_PARAM_KEYS) {
    const val = query[key];
    if (typeof val === 'string') {
      filters[key] = val;
    }
  }
  return filters;
}

function extractPaginationParams(query: Record<string, unknown>): ApiPaginationParams {
  const pagination: ApiPaginationParams = {};
  for (const key of PAGINATION_PARAM_KEYS) {
    const val = query[key];
    if (typeof val === 'string') {
      pagination[key] = val;
    }
  }
  return pagination;
}

export class SongController {
  async getAllSongs(req: Request, res: Response) {
    try {
      const filters = extractFilterParams(req.query as Record<string, unknown>);
      const pagination = extractPaginationParams(req.query as Record<string, unknown>);
      const result = await songService.querySongs({ filters, pagination });
      const data = result.data.map((song: ISong) => ({
        ...(song.toObject ? song.toObject() : song),
        genres: normalizeGenres(song.genres || []),
      }));
      res.json({ ...result, data });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch songs' });
    }
  }

  async getSongById(req: Request, res: Response) {
    try {
      const song = await songService.getSongById(req.params.id);
      if (!song) {
        res.status(404).json({ error: 'Song not found' });
        return;
      }
      const normalizedSong = {
        ...song.toObject(),
        genres: normalizeGenres(song.genres),
      };
      res.json(normalizedSong);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch song' });
    }
  }

  async createSong(req: Request, res: Response) {
    try {
      const { name, artist, genres } = req.body;
      if (!name || !artist) {
        res.status(400).json({ error: 'Missing required fields' });
        return;
      }
      const song = await songService.createSong({ title: name, artist, genres: genres || [] });
      res.status(201).json(song);
    } catch (error) {
      res.status(500).json({ error: 'Failed to create song' });
    }
  }

  async updateSong(req: Request, res: Response) {
    try {
      const song = await songService.updateSong(req.params.id, req.body);
      if (!song) {
        res.status(404).json({ error: 'Song not found' });
        return;
      }
      res.json(song);
    } catch (error) {
      res.status(500).json({ error: 'Failed to update song' });
    }
  }

  async deleteSong(req: Request, res: Response) {
    try {
      const song = await songService.deleteSong(req.params.id);
      if (!song) {
        res.status(404).json({ error: 'Song not found' });
        return;
      }
      res.json({ message: 'Song deleted' });
    } catch (error) {
      res.status(500).json({ error: 'Failed to delete song' });
    }
  }

  async updateMetadata(req: Request, res: Response) {
    try {
      const song = await songService.updateSongMetadata(req.params.id, req.body);
      if (!song) {
        res.status(404).json({ error: 'Song not found' });
        return;
      }
      res.json(song);
    } catch (error) {
      res.status(500).json({ error: 'Failed to update metadata' });
    }
  }

  private readonly ALLOWED_BATCH_FIELDS = new Set([
    'artist', 'genres', 'grouping', 'bpm', 'keyCamelot', 'year', 'rating',
  ]);

  private sanitiseBatchData(data: Record<string, unknown>): Record<string, unknown> {
    const clean: Record<string, unknown> = {};
    for (const key of Object.keys(data)) {
      if (this.ALLOWED_BATCH_FIELDS.has(key)) {
        clean[key] = data[key];
      }
    }
    return clean;
  }

  async updateMetadataBatch(req: Request, res: Response) {
    try {
      const { updates } = req.body as { updates: { id: string; data: Record<string, unknown> }[] };
      if (!Array.isArray(updates) || updates.length === 0) {
        res.status(400).json({ error: 'Missing or empty updates array' });
        return;
      }

      const updated: Record<string, unknown>[] = [];
      const errors: { id: string; error: string }[] = [];

      for (const { id, data } of updates) {
        try {
          const sanitised = this.sanitiseBatchData(data);
          if (Object.keys(sanitised).length === 0) continue;
          const song = await songService.updateSongMetadata(id, sanitised);
          if (song) {
            updated.push(song.toObject ? song.toObject() : song);
          } else {
            errors.push({ id, error: 'Song not found' });
          }
        } catch (err) {
          errors.push({ id, error: err instanceof Error ? err.message : 'Unknown error' });
        }
      }

      res.json({ success: true, updated, errors });
    } catch (error) {
      res.status(500).json({ error: 'Failed to update batch metadata' });
    }
  }

  async getHistory(req: Request, res: Response) {
    try {
      const history = await songService.getHistory(req.params.id);

      const diffFields: (keyof IHistorySnapshot)[] = [
        'title', 'artist', 'genres', 'grouping',
        'bpm', 'keyCamelot', 'rating', 'year', 'favorite',
      ];

      type SnapshotDiff = { field: string; value: string | string[] };

      const exportSessionIds = [...new Set(
        history.flatMap((entry) => (entry.exportSessionIds ?? []).map(String)),
      )];
      const exportSessions = exportSessionIds.length > 0
        ? await ExportSession.find({ _id: { $in: exportSessionIds } }).select({ startedAt: 1 })
        : [];
      const exportSessionById = new Map(
        exportSessions.map((session) => [String(session._id), session.startedAt]),
      );

      const withDiffs = history.map((entry, i) => {
        const obj = entry.toObject();
        const diffs: SnapshotDiff[] = [];
        if (i > 0) {
          const prev = history[i - 1].snapshot;
          for (const field of diffFields) {
            const curr = obj.snapshot[field];
            const prevVal = prev[field];
            if (JSON.stringify(curr) !== JSON.stringify(prevVal)) {
              if (Array.isArray(curr)) {
                diffs.push({ field, value: curr.slice() });
              } else if (curr !== undefined && curr !== null && curr !== '') {
                diffs.push({ field, value: String(curr) });
              }
            }
          }
        }
        const exportedTo = ((obj.exportSessionIds ?? []) as unknown[])
          .map((id: unknown) => ({ _id: String(id), startedAt: exportSessionById.get(String(id)) }))
          .filter((session: { startedAt?: Date }) => session.startedAt !== undefined);
        return { ...obj, diff: diffs, exportSessions: exportedTo };
      });

      res.json(withDiffs);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch history' });
    }
  }

  async getGenreStats(req: Request, res: Response) {
    try {
      const filters = extractFilterParams(req.query as Record<string, unknown>);
      const stats = await songService.getFilteredGenreStats(filters);
      res.json(stats);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch genre stats' });
    }
  }
}

export const songController = new SongController();
