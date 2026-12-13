import mongoose, { Schema, Document, Types } from 'mongoose';
import { normalizeArtistTitle, normalizeGenres } from '../services/songService.js';
import { EDITABLE_FIELDS, HistoryContext, recordHistoryEntry, snapshotFromSong } from '../services/historyService.js';

export type SourceFormat = 'aiff' | 'wav' | 'alac' | 'aac' | 'mp3' | 'applemusicstream';

export interface ISource {
  sourceType: 'applemusic' | 'rekordbox' | 'djaypro' | 'local' | 'manual';
  format?: SourceFormat;
  appleMusicId?: string;
  filePath?: string;
  fileSize?: number;
  bitRate?: number;
  fileType?: string;
  dateModified?: Date;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Mongoose Mixed (free-form per-source metadata)
  sourceMetadata?: Record<string, any>;
  lastImportDate: Date;
}

export interface ISong extends Document {
  title: string;
  artist: string;
  album: string;
  duration?: number; // in milliseconds - used for matching
  genres: string[];
  grouping: string[];
  bpm?: number;
  year?: number;
  keyCamelot?: number; // Canonical Camelot index 0..23 (standard wheel); source of truth
  rating?: number; // 0-5 scale (can be fractional)
  favorite?: 'starred' | 'normal' | 'disliked'; // Triage marker
  artistTitleNormalized: string; // Normalized artist + title for fast matching
  canonicalAppleMusicId?: string; // Primary Apple Music persistent ID for this track.
                                  // Elected by format hierarchy; always one of appleMusicIds.
  appleMusicIds: string[];        // All known Apple Music persistent IDs from import sources.
                                  // Used for cross-source matching.
  sources: ISource[];
  lastEditedAt?: Date; // Last change to an editable field
  importedFromAppleMusicAt?: Date; // Last import that took editable values from Apple Music
  exportedToAppleMusicAt?: Date; // Last complete, verified export to Apple Music
  lastExportSessionId?: Types.ObjectId;
  lastExportAttemptAt?: Date;
  lastExportOutcome?: 'ok' | 'failed' | 'skipped';
  lastExportErrorCode?:
    | 'noAppleMusicId'
    | 'trackNotFound'
    | 'timeout'
    | 'musicUnavailable'
    | 'permissionDenied'
    | 'writeFailed'
    | 'verificationFailed';
  lastExportErrorMessage?: string;
  createdAt: Date;
  updatedAt: Date;
}

const sourceSchema = new Schema<ISource>(
  {
    sourceType: {
      type: String,
      required: true,
      enum: ['applemusic', 'rekordbox', 'djaypro', 'local', 'manual'],
    },
    format: {
      type: String,
      enum: ['aiff', 'wav', 'alac', 'aac', 'mp3', 'applemusicstream'],
    },
    appleMusicId: {
      type: String,
      trim: true,
    },
    filePath: {
      type: String,
      trim: true,
    },
    fileSize: {
      type: Number,
    },
    bitRate: {
      type: Number,
    },
    fileType: {
      type: String,
      trim: true,
    },
    dateModified: {
      type: Date,
    },
    sourceMetadata: {
      type: Schema.Types.Mixed,
    },
    lastImportDate: {
      type: Date,
      default: () => new Date(),
    },
  },
  { _id: false }
);

const songSchema = new Schema<ISong>(
  {
    title: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    artist: {
      type: String,
      trim: true,
      index: true,
    },
    album: {
      type: String,
      trim: true,
    },
    duration: {
      type: Number, // milliseconds - used for matching
      index: true,
    },
    genres: {
      type: [String],
      default: [],
      index: true,
    },
    grouping: {
      type: [String],
      default: [],
    },
    bpm: {
      type: Number,
    },
    year: {
      type: Number,
    },
    keyCamelot: {
      type: Number,
      index: true,
    },
    rating: {
      type: Number, // 0-5 scale (can be fractional)
    },
    favorite: {
      type: String,
      enum: ['starred', 'normal', 'disliked'],
    },
    canonicalAppleMusicId: {
      type: String,
      trim: true,
      index: true,
    },
    appleMusicIds: {
      type: [String],
      default: [],
    },
    artistTitleNormalized: {
      type: String,
      trim: true,
      index: true,
    },
    sources: {
      type: [sourceSchema],
      default: [],
    },
    lastEditedAt: {
      type: Date,
      index: true,
    },
    importedFromAppleMusicAt: {
      type: Date,
    },
    exportedToAppleMusicAt: {
      type: Date,
    },
    lastExportSessionId: {
      type: Schema.Types.ObjectId,
    },
    lastExportAttemptAt: {
      type: Date,
    },
    lastExportOutcome: {
      type: String,
      enum: ['ok', 'failed', 'skipped'],
    },
    lastExportErrorCode: {
      type: String,
      enum: [
        'noAppleMusicId',
        'trackNotFound',
        'timeout',
        'musicUnavailable',
        'permissionDenied',
        'writeFailed',
        'verificationFailed',
      ],
    },
    lastExportErrorMessage: {
      type: String,
    },
  },
  {
    timestamps: true,
  }
);

// Compound index for matching: normalized artist + title + duration
songSchema.index({ artistTitleNormalized: 1, duration: 1 });

// Pre-validate middleware to auto-populate artistTitleNormalized and normalize genres
// Runs before validation so required checks pass
songSchema.pre('validate', function(next) {
  if (this.isModified('artist') || this.isModified('title') || this.isNew) {
    this.artistTitleNormalized = normalizeArtistTitle(this.artist, this.title);
  }

  // Normalize genres: trim whitespace and remove duplicates (case-sensitive)
  if (this.isModified('genres') || this.isNew) {
    this.genres = normalizeGenres(this.genres);
  }

  next();
});

interface SongLocals {
  history?: HistoryContext;
  historyChanged?: boolean;
}

songSchema.pre('save', function (next) {
  const doc = this as ISong & { $locals: SongLocals };
  doc.$locals.history ??= { sourceType: 'manual' };

  const editableChanged = doc.isNew
    || EDITABLE_FIELDS.some((field) => doc.isModified(field));
  const favouriteChanged = doc.isModified('favorite');

  doc.$locals.historyChanged = editableChanged || favouriteChanged;

  if (editableChanged && !doc.$locals.history.skipLastEditedAt) {
    doc.lastEditedAt = new Date();
  }

  next();
});

songSchema.post('save', async function (doc: ISong) {
  const locals = (doc as unknown as { $locals: SongLocals }).$locals;
  if (!locals.historyChanged) return;
  await recordHistoryEntry(doc._id, snapshotFromSong(doc), locals.history);
});

export const Song = mongoose.model<ISong>('Song', songSchema);
