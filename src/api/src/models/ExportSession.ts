import mongoose, { Schema, Document } from 'mongoose';

export type ExportSessionStatus = 'running' | 'completed' | 'stopped' | 'interrupted' | 'failed';

export interface IExportSession extends Document {
  kind: 'bulk';
  status: ExportSessionStatus;
  startedAt: Date;
  finishedAt?: Date;
  stopRequested: boolean;
  plannedCount: number;
  attemptedCount: number;
  okCount: number;
  failedCount: number;
  skippedCount: number;
  abortCode?: string;
  abortMessage?: string;
  currentSongId?: mongoose.Types.ObjectId;
}

const exportSessionSchema = new Schema<IExportSession>(
  {
    kind: {
      type: String,
      enum: ['bulk'],
      default: 'bulk',
      required: true,
    },
    status: {
      type: String,
      enum: ['running', 'completed', 'stopped', 'interrupted', 'failed'],
      required: true,
    },
    startedAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    finishedAt: {
      type: Date,
    },
    stopRequested: {
      type: Boolean,
      default: false,
    },
    plannedCount: {
      type: Number,
      default: 0,
    },
    attemptedCount: {
      type: Number,
      default: 0,
    },
    okCount: {
      type: Number,
      default: 0,
    },
    failedCount: {
      type: Number,
      default: 0,
    },
    skippedCount: {
      type: Number,
      default: 0,
    },
    abortCode: {
      type: String,
    },
    abortMessage: {
      type: String,
    },
    currentSongId: {
      type: Schema.Types.ObjectId,
    },
  },
  { timestamps: false },
);

export const ExportSession = mongoose.model<IExportSession>('ExportSession', exportSessionSchema);
