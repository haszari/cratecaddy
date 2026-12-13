export type SourceFormat = 'aiff' | 'wav' | 'alac' | 'aac' | 'mp3' | 'applemusicstream';

export interface ISource {
  sourceType: 'applemusic' | 'rekordbox' | 'djaypro' | 'local' | 'manual';
  format?: SourceFormat;
  appleMusicId?: string;
  filePath?: string;
  /** Derived at Snapshot time: a local file, as opposed to a streaming source. */
  isLocal?: boolean;
  fileSize?: number;
  bitRate?: number;
  fileType?: string;
  sourceMetadata?: {
    isAppleMusic?: boolean;
    fileType?: string;
    [key: string]: unknown;
  };
  lastImportDate?: Date;
}

export interface AppleMusicCopy {
  appleMusicId: string;
  format?: string;
}

export interface Song {
  _id?: string;
  title: string;
  artist: string;
  album: string;
  genres: string[];
  bpm?: number;
  rating?: number;
  keyCamelot?: number;
  year?: number;
  grouping?: string[];
  canonicalAppleMusicId?: string;
  favorite?: 'starred' | 'normal' | 'disliked';
  appleMusicIds?: string[];
  sources: ISource[];
  copies?: AppleMusicCopy[];
  lastEditedAt?: string;
  importedFromAppleMusicAt?: string;
  exportedToAppleMusicAt?: string;
  lastExportAttemptAt?: string;
  lastExportOutcome?: 'ok' | 'failed' | 'skipped';
  lastExportSessionId?: string;
  lastExportErrorCode?: string;
  lastExportErrorMessage?: string;
}

export interface ExportDelta {
  field: string;
  from: unknown;
  to: unknown;
}

export interface PendingExportSong {
  song: Song;
  delta: ExportDelta[];
  /** Null when no import/export has yet established what Apple last saw. */
  baselineAt?: string | null;
}

export interface ExportSession {
  _id: string;
  status: 'running' | 'completed' | 'stopped' | 'interrupted' | 'failed';
  startedAt: string;
  finishedAt?: string;
  stopRequested: boolean;
  plannedCount: number;
  attemptedCount: number;
  okCount: number;
  failedCount: number;
  skippedCount: number;
  abortCode?: string;
  abortMessage?: string;
  currentSongId?: string;
}

export interface ExportStatus {
  state: 'idle' | 'running';
  session: ExportSession | null;
  lastSessions: ExportSession[];
  pendingCount: number;
  unexportableCount: number;
}

export interface ExportSessionDetail {
  session: ExportSession;
  written: {
    songId: string;
    dateEdited: string;
    snapshot: Record<string, unknown> & { title: string; artist: string };
    copies?: AppleMusicCopy[];
  }[];
  failed: {
    songId: string;
    title: string;
    artist: string;
    errorCode?: string;
    errorMessage?: string;
    attemptedAt?: string;
    copies?: AppleMusicCopy[];
  }[];
}

export interface TagInfo {
  count: number;
}

export interface PaginatedResponse<T> {
  data: T[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  shuffleSeed?: string;
}
