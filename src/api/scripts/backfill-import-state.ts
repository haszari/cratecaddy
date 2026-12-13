/**
 * Backfill lastImportedAt for Songs created before dirty tracking existed.
 *
 * Every Song in the Library was imported at least once, so its last change is
 * the closest honest "last imported" timestamp. Without this, every Song would
 * start dirty because lastImportedAt is missing.
 *
 * Idempotent: only touches Songs without lastImportedAt.
 *
 * Usage: npm run backfill:import-state
 */

import mongoose from 'mongoose';
import { config } from '../src/config/env.js';
import { Song } from '../src/models/Song.js';

async function backfill(): Promise<void> {
  await mongoose.connect(config.mongoUri);
  console.log(`Connected to MongoDB: ${config.mongoUri}`);

  // Only untouched Songs: a Song already edited under the new code has
  // lastEditedAt, and stamping lastImportedAt = updatedAt would wrongly clear
  // its dirty state.
  const result = await Song.updateMany(
    { lastImportedAt: { $exists: false }, lastEditedAt: { $exists: false } },
    [{ $set: { lastImportedAt: '$updatedAt' } }],
  );

  console.log(`Backfilled lastImportedAt on ${result.modifiedCount} of ${result.matchedCount} Songs.`);
  await mongoose.disconnect();
}

backfill().catch((error) => {
  console.error('Backfill failed:', error);
  process.exit(1);
});
