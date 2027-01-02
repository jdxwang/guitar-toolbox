import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CURRENT_SCHEMA_VERSION } from '../../core/constants';
import { toPosixRelativePath } from '../../core/filename';
import type { DamagedFileReport } from '../../core/ipc';
import { formatLocalDate } from '../../core/practiceTracker';
import { BackupMarkerSchema, LibraryMetaSchema, SafeIdSchema } from '../../core/schemas';
import { renameWithRetry, writeJsonAtomic } from './atomicWrite';
import {
  copyLibraryFileToPath,
  isLibraryPathError,
  readLibraryFileText,
  resolveLibraryPath,
} from './libraryPath';

export const BACKUP_MARKER_FILENAME = '.guitar-toolbox-backup.json';

export interface DailyBackupResult {
  status: 'created' | 'already_exists' | 'incomplete';
  issues: DamagedFileReport[];
}

const MAX_DAILY_BACKUPS = 14;

/**
 * On the first launch each day, copies all JSON and JSONL files (excluding pdfs/ and lock.json)
 * into backups/YYYY-MM-DD/ with a library-scoped marker file, and prunes only app-created
 * backup folders beyond the latest 14 days.
 *
 * Skips and reports individual unreadable/linked files instead of aborting the whole backup,
 * marks backups with skipped files as incomplete so they are retried on the next launch, and
 * only ignores a missing sessions folder.
 */
export async function runDailyBackupWithReport(
  libraryPath: string,
  now = new Date(),
  expectedLibraryId?: string
): Promise<DailyBackupResult> {
  const dateKey = formatLocalDate(now);
  const backupsRoot = await resolveLibraryPath(libraryPath, ['backups']);
  const backupsStat = await fs.lstat(backupsRoot).catch((err) => {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') return null;
    throw err;
  });
  if (backupsStat && !backupsStat.isDirectory()) {
    throw new Error('Cannot run backup: backups path is not a folder.');
  }

  let libraryId: string;
  if (expectedLibraryId !== undefined) {
    libraryId = SafeIdSchema.parse(expectedLibraryId);
  } else {
    const metaRaw = JSON.parse(await readLibraryFileText(libraryPath, ['library.json'])) as unknown;
    libraryId = LibraryMetaSchema.parse(metaRaw).libraryId;
  }

  const todayDir = await resolveLibraryPath(libraryPath, ['backups', dateKey]);
  let replaceExistingIncomplete = false;

  try {
    const existingStat = await fs.lstat(todayDir);
    if (!existingStat.isDirectory()) {
      throw new Error(`Cannot run backup: backups/${dateKey} is not a folder.`);
    }
    // Check if today's backup has a complete marker for this library
    try {
      const markerText = await readLibraryFileText(libraryPath, [
        'backups',
        dateKey,
        BACKUP_MARKER_FILENAME,
      ]);
      const parsedMarker = BackupMarkerSchema.safeParse(JSON.parse(markerText));
      if (
        parsedMarker.success &&
        parsedMarker.data.libraryId === libraryId &&
        parsedMarker.data.complete
      ) {
        return { status: 'already_exists', issues: [] };
      }
      if (parsedMarker.success && parsedMarker.data.libraryId === libraryId && !parsedMarker.data.complete) {
        replaceExistingIncomplete = true;
      } else {
        // Unmarked or foreign folder: never overwrite it
        return { status: 'already_exists', issues: [] };
      }
    } catch {
      // Unmarked or unreadable folder: leave it untouched
      return { status: 'already_exists', issues: [] };
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }

  const issues: DamagedFileReport[] = [];
  const tmpDirName = `.tmp-${dateKey}-${crypto.randomUUID()}`;
  const tmpDir = await resolveLibraryPath(libraryPath, ['backups', tmpDirName]);
  await fs.mkdir(tmpDir, { recursive: true });

  const formatIssueReason = (err: unknown): string => {
    if (isLibraryPathError(err)) {
      return 'Symbolic link is not allowed inside the library';
    }
    return err instanceof Error ? err.message : String(err);
  };

  try {
    // Copy top-level library.json and settings.json
    for (const topFile of ['library.json', 'settings.json']) {
      try {
        await copyLibraryFileToPath(libraryPath, [topFile], path.join(tmpDir, topFile));
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code === 'ENOENT') continue;
        issues.push({ relativePath: topFile, reason: formatIssueReason(err) });
      }
    }

    // Copy documents/*.json and songs/*.json
    for (const dirName of ['documents', 'songs']) {
      let srcDir: string;
      try {
        srcDir = await resolveLibraryPath(libraryPath, [dirName]);
      } catch (err) {
        issues.push({ relativePath: dirName, reason: formatIssueReason(err) });
        continue;
      }
      const dstDir = path.join(tmpDir, dirName);
      let entries: string[];
      try {
        entries = await fs.readdir(srcDir);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code === 'ENOENT') continue;
        issues.push({ relativePath: dirName, reason: formatIssueReason(err) });
        continue;
      }
      const jsonFiles = entries.filter((f) => f.endsWith('.json') && !f.startsWith('.tmp-'));
      let createdDstDir = false;
      for (const f of jsonFiles) {
        if (!createdDstDir) {
          await fs.mkdir(dstDir, { recursive: true });
          createdDstDir = true;
        }
        try {
          await copyLibraryFileToPath(libraryPath, [dirName, f], path.join(dstDir, f));
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | null)?.code;
          if (code === 'ENOENT') continue;
          issues.push({
            relativePath: toPosixRelativePath(dirName, f),
            reason: formatIssueReason(err),
          });
        }
      }
    }

    // Copy sessions/<deviceId>/*.jsonl (ignore only a missing sessions folder)
    let sessionsSrc: string | null = null;
    try {
      sessionsSrc = await resolveLibraryPath(libraryPath, ['sessions']);
    } catch (err) {
      issues.push({ relativePath: 'sessions', reason: formatIssueReason(err) });
    }

    if (sessionsSrc) {
      let deviceDirs: string[] | null = null;
      try {
        deviceDirs = await fs.readdir(sessionsSrc);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code !== 'ENOENT') {
          issues.push({ relativePath: 'sessions', reason: formatIssueReason(err) });
        }
      }

      if (deviceDirs) {
        for (const dev of deviceDirs) {
          const devRel = toPosixRelativePath('sessions', dev);
          let devSrc: string;
          try {
            devSrc = await resolveLibraryPath(libraryPath, ['sessions', dev]);
          } catch (err) {
            issues.push({ relativePath: devRel, reason: formatIssueReason(err) });
            continue;
          }
          let stat;
          try {
            stat = await fs.lstat(devSrc);
          } catch (err) {
            const code = (err as NodeJS.ErrnoException | null)?.code;
            if (code !== 'ENOENT') {
              issues.push({ relativePath: devRel, reason: formatIssueReason(err) });
            }
            continue;
          }
          if (!stat.isDirectory()) continue;

          let devFiles: string[];
          try {
            devFiles = (await fs.readdir(devSrc)).filter((f) => f.endsWith('.jsonl'));
          } catch (err) {
            const code = (err as NodeJS.ErrnoException | null)?.code;
            if (code !== 'ENOENT') {
              issues.push({ relativePath: devRel, reason: formatIssueReason(err) });
            }
            continue;
          }

          if (devFiles.length === 0) continue;
          const devDst = path.join(tmpDir, 'sessions', dev);
          let createdDevDst = false;
          for (const f of devFiles) {
            if (!createdDevDst) {
              await fs.mkdir(devDst, { recursive: true });
              createdDevDst = true;
            }
            try {
              await copyLibraryFileToPath(libraryPath, ['sessions', dev, f], path.join(devDst, f));
            } catch (err) {
              const code = (err as NodeJS.ErrnoException | null)?.code;
              if (code === 'ENOENT') continue;
              issues.push({
                relativePath: toPosixRelativePath('sessions', dev, f),
                reason: formatIssueReason(err),
              });
            }
          }
        }
      }
    }

    const complete = issues.length === 0;
    const marker = BackupMarkerSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      libraryId,
      backupDate: dateKey,
      createdAt: now.toISOString(),
      complete,
    });
    await writeJsonAtomic(path.join(tmpDir, BACKUP_MARKER_FILENAME), marker);

    if (replaceExistingIncomplete) {
      const existingFiles = await listBackupRelativeFiles(todayDir);
      const newFiles = await listBackupRelativeFiles(tmpDir);
      let losesFiles = false;
      for (const rel of existingFiles) {
        if (!newFiles.has(rel)) {
          losesFiles = true;
          break;
        }
      }
      if (losesFiles) {
        await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
        return { status: 'incomplete', issues };
      }

      const staleDir = await resolveLibraryPath(libraryPath, [
        'backups',
        `.stale-${dateKey}-${crypto.randomUUID()}`,
      ]);
      await renameWithRetry(todayDir, staleDir);
      try {
        await renameWithRetry(tmpDir, todayDir);
      } catch (err) {
        await renameWithRetry(staleDir, todayDir).catch(() => {});
        throw err;
      }
      await fs.rm(staleDir, { recursive: true, force: true }).catch(() => {});
    } else {
      await renameWithRetry(tmpDir, todayDir);
    }
  } catch (err) {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  // Prune only real backup folders created by this library beyond MAX_DAILY_BACKUPS
  try {
    const entries = await fs.readdir(backupsRoot);
    const managedDayDirs: string[] = [];
    for (const name of entries) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
      let entryPath: string;
      try {
        entryPath = await resolveLibraryPath(libraryPath, ['backups', name]);
      } catch {
        continue;
      }
      const stat = await fs.lstat(entryPath).catch(() => null);
      if (!stat || !stat.isDirectory()) continue;

      try {
        const markerText = await readLibraryFileText(libraryPath, [
          'backups',
          name,
          BACKUP_MARKER_FILENAME,
        ]);
        const markerJson = JSON.parse(markerText) as unknown;
        const parsedMarker = BackupMarkerSchema.safeParse(markerJson);
        if (parsedMarker.success && parsedMarker.data.libraryId === libraryId) {
          managedDayDirs.push(name);
        }
      } catch {
        // Leave unmarked or unreadable dated folders untouched
      }
    }

    managedDayDirs.sort();
    if (managedDayDirs.length > MAX_DAILY_BACKUPS) {
      const toRemove = managedDayDirs.slice(0, managedDayDirs.length - MAX_DAILY_BACKUPS);
      for (const oldDir of toRemove) {
        const target = await resolveLibraryPath(libraryPath, ['backups', oldDir]);
        await fs.rm(target, { recursive: true, force: true }).catch(() => {});
      }
    }
  } catch {
    // Best-effort prune
  }

  return { status: issues.length === 0 ? 'created' : 'incomplete', issues };
}

async function listBackupRelativeFiles(
  rootDir: string,
  prefix = ''
): Promise<Set<string>> {
  const files = new Set<string>();
  const currentDir = prefix ? path.join(rootDir, prefix) : rootDir;
  let entries: string[];
  try {
    entries = await fs.readdir(currentDir);
  } catch {
    return files;
  }
  for (const name of entries) {
    if (!prefix && name === BACKUP_MARKER_FILENAME) continue;
    const rel = prefix ? `${prefix}/${name}` : name;
    const full = path.join(currentDir, name);
    const stat = await fs.lstat(full).catch(() => null);
    if (!stat) continue;
    if (stat.isDirectory()) {
      const nested = await listBackupRelativeFiles(rootDir, rel);
      for (const f of nested) files.add(f);
    } else if (stat.isFile()) {
      files.add(rel);
    }
  }
  return files;
}
