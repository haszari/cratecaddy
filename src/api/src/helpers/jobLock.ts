import { mkdir, open, readFile, rm } from 'fs/promises';
import os from 'os';
import path from 'path';

export type AppleJob = 'export' | 'import';

export interface AppleJobLock {
  job: AppleJob;
  pid: number;
  startedAt: string;
}

export const APPLE_JOB_LOCK_PATH = path.join(os.homedir(), '.cratecaddy', 'apple-jobs.lock');

const MAX_LOCK_AGE_MS = 6 * 60 * 60 * 1000;

export class AppleJobLockError extends Error {
  constructor(readonly heldBy: AppleJobLock | null) {
    super(
      heldBy
        ? `Apple Music is busy with an ${heldBy.job} job (pid ${heldBy.pid}).`
        : 'Apple Music is busy with another job.',
    );
    this.name = 'AppleJobLockError';
  }
}

export async function readAppleJobLock(): Promise<AppleJobLock | null> {
  try {
    const raw = await readFile(APPLE_JOB_LOCK_PATH, 'utf8');
    const parsed = JSON.parse(raw) as AppleJobLock;
    if (typeof parsed?.pid !== 'number' || typeof parsed?.startedAt !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function lockIsStale(lock: AppleJobLock): boolean {
  if (!pidIsAlive(lock.pid)) return true;
  const startedAt = Date.parse(lock.startedAt);
  return Number.isNaN(startedAt) || Date.now() - startedAt > MAX_LOCK_AGE_MS;
}

export async function acquireAppleJobLock(job: AppleJob): Promise<void> {
  await mkdir(path.dirname(APPLE_JOB_LOCK_PATH), { recursive: true });
  const lock: AppleJobLock = {
    job,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };

  try {
    const handle = await open(APPLE_JOB_LOCK_PATH, 'wx');
    await handle.writeFile(JSON.stringify(lock), 'utf8');
    await handle.close();
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }

  const existing = await readAppleJobLock();
  if (existing && !lockIsStale(existing)) {
    throw new AppleJobLockError(existing);
  }

  await rm(APPLE_JOB_LOCK_PATH, { force: true });
  await acquireAppleJobLock(job);
}

export async function releaseAppleJobLock(): Promise<void> {
  const existing = await readAppleJobLock();
  if (existing?.pid === process.pid) {
    await rm(APPLE_JOB_LOCK_PATH, { force: true });
  }
}
