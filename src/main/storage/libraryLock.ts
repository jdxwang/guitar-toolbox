import fs from 'node:fs/promises';
import os from 'node:os';
import { CURRENT_SCHEMA_VERSION, LOCK_STALE_THRESHOLD_MS } from '../../core/constants';
import { detectNewerSchemaVersion, LockSchema, type LibraryLock } from '../../core/schemas';
import { writeJsonAtomic } from './atomicWrite';
import { readLibraryFileText, resolveLibraryPath } from './libraryPath';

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
  let rawText: string;
  try {
    rawText = await readLibraryFileText(libraryPath, [LOCK_FILENAME]);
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
  const lockPath = await resolveLibraryPath(libraryPath, [LOCK_FILENAME]);
  await writeJsonAtomic(lockPath, lock);
  return lock;
}

export type VerifyLockResult =
  | { status: 'valid'; lock: LibraryLock }
  | {
      status: 'lost';
      reason: 'missing' | 'damaged' | 'mismatch' | 'locked_by_other';
      lock?: LibraryLock;
    }
  | { status: 'newer_schema'; foundVersion: number };

export type RefreshLockResult =
  | { status: 'refreshed'; lock: LibraryLock }
  | {
      status: 'lost';
      reason: 'missing' | 'damaged' | 'mismatch' | 'locked_by_other';
      lock?: LibraryLock;
    }
  | { status: 'newer_schema'; foundVersion: number };

/**
 * Verifies that lock.json on disk is the exact lock instance currently held by this store.
 * Throws filesystem errors if the library root itself is unreachable (e.g. disconnected drive)
 * so callers can distinguish transient network drops from lock loss.
 */
export async function verifyOwnLibraryLock(
  libraryPath: string,
  expectedLock: LibraryLock
): Promise<VerifyLockResult> {
  // Confirm the library folder itself is reachable before inspecting lock.json
  await fs.stat(libraryPath);

  let rawText: string;
  try {
    rawText = await readLibraryFileText(libraryPath, [LOCK_FILENAME]);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') {
      return { status: 'lost', reason: 'missing' };
    }
    throw err;
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText);
  } catch {
    return { status: 'lost', reason: 'damaged' };
  }

  const newer = detectNewerSchemaVersion(rawJson);
  if (newer !== null) {
    return { status: 'newer_schema', foundVersion: newer };
  }

  const parsed = LockSchema.safeParse(rawJson);
  if (!parsed.success) {
    return { status: 'lost', reason: 'damaged' };
  }

  const onDisk = parsed.data;
  if (onDisk.deviceId !== expectedLock.deviceId) {
    return { status: 'lost', reason: 'locked_by_other', lock: onDisk };
  }
  if (onDisk.acquiredAt !== expectedLock.acquiredAt) {
    return { status: 'lost', reason: 'mismatch', lock: onDisk };
  }

  return { status: 'valid', lock: onDisk };
}

export async function refreshLibraryLock(
  libraryPath: string,
  currentLock: LibraryLock,
  now: Date = new Date()
): Promise<RefreshLockResult> {
  const check = await verifyOwnLibraryLock(libraryPath, currentLock);
  if (check.status === 'newer_schema') {
    return { status: 'newer_schema', foundVersion: check.foundVersion };
  }
  if (check.status === 'lost') {
    return { status: 'lost', reason: check.reason, lock: check.lock };
  }

  const updated: LibraryLock = {
    ...currentLock,
    refreshedAt: now.toISOString(),
  };
  const lockPath = await resolveLibraryPath(libraryPath, [LOCK_FILENAME]);
  await writeJsonAtomic(lockPath, updated);
  return { status: 'refreshed', lock: updated };
}

export async function releaseLibraryLock(
  libraryPath: string,
  currentDeviceId: string
): Promise<void> {
  try {
    const rawText = await readLibraryFileText(libraryPath, [LOCK_FILENAME]);
    const parsed = LockSchema.safeParse(JSON.parse(rawText));
    if (parsed.success && parsed.data.deviceId !== currentDeviceId) {
      // Another device took over the lock; do not delete theirs
      return;
    }
    const lockPath = await resolveLibraryPath(libraryPath, [LOCK_FILENAME]);
    await fs.unlink(lockPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') {
      return;
    }
    // Ignore parse errors or transient network errors on exit
  }
}
