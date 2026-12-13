/**
 * API data source. The static static site build swaps this module for `snapshotClient`
 * via the `@data` alias, so hooks and pages never know which one is running.
 */
import type {
  Song,
  PaginatedResponse,
  PendingExportSong,
  ExportSession,
  ExportSessionDetail,
  ExportStatus,
} from '../types';
import { FILTER_PARAM_KEYS, PAGINATION_PARAM_KEYS } from '@cratecaddy-api/apiParams';
import type { ApiSongParams, ApiGenreStatsParams } from '@cratecaddy-api/apiParams';

const API_URL = import.meta.env.VITE_API_URL || '';

function buildQueryString(params: ApiSongParams): string {
  const parts: string[] = [];
  for (const key of [...FILTER_PARAM_KEYS, ...PAGINATION_PARAM_KEYS]) {
    const val = params[key];
    if (val !== undefined && val !== null && val !== '') {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(val))}`);
    }
  }
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

export async function fetchSongs(params?: ApiSongParams): Promise<PaginatedResponse<Song>> {
  const qs = params ? buildQueryString(params) : '';
  const response = await fetch(`${API_URL}/api/songs${qs}`);

  if (!response.ok) {
    throw new Error(`Failed to fetch songs: ${response.statusText}`);
  }

  return response.json();
}

export async function fetchSongById(id: string): Promise<Song> {
  const response = await fetch(`${API_URL}/api/songs/${id}`);

  if (!response.ok) {
    throw new Error(`Failed to fetch song: ${response.statusText}`);
  }

  return response.json();
}

export async function updateSongMetadata(
  id: string,
  data: Partial<Song>,
): Promise<Song> {
  const response = await fetch(`${API_URL}/api/songs/${id}/metadata`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    throw new Error(`Failed to update metadata: ${response.statusText}`);
  }

  return response.json();
}

export async function fetchExportStatus(): Promise<ExportStatus> {
  const response = await fetch(`${API_URL}/api/exports/status`);
  if (!response.ok) throw new Error(`Failed to read export status: ${response.statusText}`);
  return response.json();
}

export async function startExport(): Promise<{ started: boolean; session: ExportSession | null }> {
  const response = await fetch(`${API_URL}/api/exports/start`, { method: 'POST' });
  if (!response.ok) {
    const body = await response.json();
    throw new Error(body.error ?? 'Failed to start export');
  }
  return response.json();
}

export async function stopExport(): Promise<{ session: ExportSession | null }> {
  const response = await fetch(`${API_URL}/api/exports/stop`, { method: 'POST' });
  if (!response.ok) {
    const body = await response.json();
    throw new Error(body.error ?? 'Failed to stop export');
  }
  return response.json();
}

export async function fetchPendingExports(
  page: number,
  limit = 100,
): Promise<PaginatedResponse<PendingExportSong>> {
  const response = await fetch(`${API_URL}/api/exports/pending?page=${page}&limit=${limit}`);
  if (!response.ok) throw new Error(`Failed to read pending exports: ${response.statusText}`);
  return response.json();
}

export async function fetchExportSessions(
  page: number,
  limit = 20,
): Promise<PaginatedResponse<ExportSession>> {
  const response = await fetch(`${API_URL}/api/exports/sessions?page=${page}&limit=${limit}`);
  if (!response.ok) throw new Error(`Failed to read export history: ${response.statusText}`);
  return response.json();
}

export async function fetchExportSession(id: string): Promise<ExportSessionDetail> {
  const response = await fetch(`${API_URL}/api/exports/sessions/${id}`);
  if (!response.ok) throw new Error(`Failed to read export session: ${response.statusText}`);
  return response.json();
}

export interface SnapshotDiff {
  field: string;
  value: string | string[];
}

export interface HistoryEntry {
  _id: string;
  songId: string;
  dateEdited: string;
  sourceType: string;
  snapshot: {
    title: string;
    artist: string;
    genres: string[];
    grouping: string[];
    bpm?: number;
    keyCamelot?: number;
    rating?: number;
    year?: number;
    favorite?: 'starred' | 'normal' | 'disliked';
  };
  diff: SnapshotDiff[];
  exportSessionIds?: string[];
  exportSessions?: { _id: string; startedAt?: string }[];
  importMeta?: Record<string, unknown>;
}

export async function fetchSongHistory(id: string): Promise<HistoryEntry[]> {
  const response = await fetch(`${API_URL}/api/songs/${id}/history`);

  if (!response.ok) {
    throw new Error(`Failed to fetch history: ${response.statusText}`);
  }

  return response.json();
}

export async function updateSongsBatch(
  updates: { id: string; data: Partial<Song> }[],
): Promise<{ success: boolean; updated: Song[]; errors: { id: string; error: string }[] }> {
  const response = await fetch(`${API_URL}/api/songs/metadata/batch`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ updates }),
  });

  if (!response.ok) {
    throw new Error(`Failed to update batch metadata: ${response.statusText}`);
  }

  return response.json();
}

export async function fetchGenreStats(params?: ApiGenreStatsParams): Promise<Array<{ genre: string; count: number }>> {
  const qs = params ? buildQueryString(params as ApiSongParams) : '';
  const response = await fetch(`${API_URL}/api/songs/stats/genres${qs}`);

  if (!response.ok) {
    throw new Error(`Failed to fetch genre stats: ${response.statusText}`);
  }

  return response.json();
}
