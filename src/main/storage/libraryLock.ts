import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CURRENT_SCHEMA_VERSION, LOCK_STALE_THRESHOLD_MS } from '../../core/constants';
import { detectNewerSchemaVersion, LockSchema, type LibraryLock } from '../../core/schemas';
import { writeJsonAtomic } from './atomicWrite';

export const LOCK_FILENAME = 'lock.json';

export type LockInspection =
  | { status: 'free' }
  | { status: 'owned_by_self'; lock: LibraryLock }
  | { status: 'expired'; lock: LibraryLock }
  | { status: 'locked_by_other'; lock: LibraryLock }
  | { status: 'newer_schema'; foundVersion: number };

export async function inspectLibraryLock(
  libraryPath: string,
  currentDeviceId: string,
  now: Date = new Date()
): Promise<LockInspection> {
  const lockPath = path.join(libraryPath, LOCK_FILENAME);
  let rawText: string;
  try {
    rawText = await fs.readFile(lockPath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') {
      return { status: 'free' };
    }
    throw err;
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText);
  } catch {
    // Damaged lock file is treated as free so a crash never permanently locks the user out
    return { status: 'free' };
  }

  const newer = detectNewerSchemaVersion(rawJson);
  if (newer !== null) {
    return { status: 'newer_schema', foundVersion: newer };
  }

  const parsed = LockSchema.safeParse(rawJson);
  if (!parsed.success) {
    return { status: 'free' };
  }

  const lock = parsed.data;
  if (lock.deviceId === currentDeviceId) {
    return { status: 'owned_by_self', lock };
  }

  const refreshedMs = Date.parse(lock.refreshedAt);
  const ageMs = now.getTime() - refreshedMs;
  if (!Number.isNaN(refreshedMs) && ageMs < LOCK_STALE_THRESHOLD_MS) {
    return { status: 'locked_by_other', lock };
  }

  return { status: 'expired', lock };
}

export async function acquireLibraryLock(
  libraryPath: string,
  deviceId: string,
  now: Date = new Date(),
  hostInfo?: { hostname?: string; platform?: string }
): Promise<LibraryLock> {
  const iso = now.toISOString();
  const lock: LibraryLock = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    deviceId,
    hostname: hostInfo?.hostname ?? os.hostname(),
    platform: hostInfo?.platform ?? process.platform,
    acquiredAt: iso,
    refreshedAt: iso,
  };
  await writeJsonAtomic(path.join(libraryPath, LOCK_FILENAME), lock);
  return lock;
}

export async function refreshLibraryLock(
  libraryPath: string,
  currentLock: LibraryLock,
  now: Date = new Date()
): Promise<LibraryLock> {
  const updated: LibraryLock = {
    ...currentLock,
    refreshedAt: now.toISOString(),
  };
  await writeJsonAtomic(path.join(libraryPath, LOCK_FILENAME), updated);
  return updated;
}

export async function releaseLibraryLock(
  libraryPath: string,
  currentDeviceId: string
): Promise<void> {
  const lockPath = path.join(libraryPath, LOCK_FILENAME);
  try {
    const rawText = await fs.readFile(lockPath, 'utf8');
    const parsed = LockSchema.safeParse(JSON.parse(rawText));
    if (parsed.success && parsed.data.deviceId !== currentDeviceId) {
      // Another device took over the lock; do not delete theirs
      return;
    }
    await fs.unlink(lockPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') {
      return;
    }
    // Ignore parse errors or transient network errors on exit
  }
}
