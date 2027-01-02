import fs from 'node:fs/promises';
import { toPosixRelativePath } from '../../core/filename';
import type { DamagedFileReport } from '../../core/ipc';
import { mergePracticeRecords } from '../../core/practiceTracker';
import {
  detectNewerSchemaVersion,
  PracticeRecordSchema,
  type PracticeRecord,
} from '../../core/schemas';
import {
  isLibraryPathError,
  openLibraryFileAppend,
  readLibraryFileText,
  resolveLibraryPath,
} from './libraryPath';
import { describeUnreadableFolder, isMissingError } from './storageErrors';

/** A record's ID and revision are already on disk with different content, so nothing was written. */
export class PracticeRecordConflictError extends Error {
  constructor(readonly conflictingKeys: ReadonlySet<string>) {
    super(
      'This practice was already saved with different details, so it was not saved again. Check History, then edit the saved record or discard this copy.'
    );
    this.name = 'PracticeRecordConflictError';
  }
}

export function getPracticeRecordKey(record: PracticeRecord): string {
  return `${record.id}::${record.revision}`;
}

/** Compares what the user saved. updatedAt changes on every retry, so it is left out. */
function getPracticeRecordContent(record: PracticeRecord): string {
  return JSON.stringify({ ...PracticeRecordSchema.parse(record), updatedAt: undefined });
}

export interface PendingJsonlAppend {
  relativeSegments: readonly string[];
  payload: string | null;
  conflictingKeys: string[];
}

export async function prepareJsonlAppend(
  libraryPath: string,
  relativeSegments: readonly string[],
  records: readonly PracticeRecord[]
): Promise<PendingJsonlAppend> {
  let existingText = '';
  let fileExists = false;
  try {
    existingText = await readLibraryFileText(libraryPath, relativeSegments);
    fileExists = true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }

  const existingContents = new Map<string, Set<string>>();
  if (fileExists && existingText.length > 0) {
    for (const line of existingText.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = PracticeRecordSchema.safeParse(JSON.parse(trimmed));
        if (parsed.success) {
          const key = getPracticeRecordKey(parsed.data);
          const contents = existingContents.get(key) ?? new Set<string>();
          contents.add(getPracticeRecordContent(parsed.data));
          existingContents.set(key, contents);
        }
      } catch {
        // Leave corrupt lines untouched
      }
    }
  }

  const conflictingKeys = records
    .filter((r) => {
      const contents = existingContents.get(getPracticeRecordKey(r));
      return contents !== undefined && !contents.has(getPracticeRecordContent(r));
    })
    .map(getPracticeRecordKey);
  const toWrite = records.filter((r) => !existingContents.has(getPracticeRecordKey(r)));
  if (toWrite.length === 0) {
    return { relativeSegments, payload: null, conflictingKeys };
  }

  const needsLeadingNewline =
    fileExists && existingText.length > 0 && !existingText.endsWith('\n');
  const payload =
    (needsLeadingNewline ? '\n' : '') +
    toWrite.map((r) => JSON.stringify(r)).join('\n') +
    '\n';
  return { relativeSegments, payload, conflictingKeys };
}

export async function writeJsonlAppend(libraryPath: string, append: PendingJsonlAppend): Promise<void> {
  if (append.payload === null) return;
  const handle = await openLibraryFileAppend(libraryPath, append.relativeSegments);
  try {
    await handle.writeFile(append.payload, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export function deriveHistorySummaries(mergedRecords: readonly PracticeRecord[]): {
  songIds: Set<string>;
  lastPractisedBpmBySongId: Record<string, number>;
} {
  const songIds = new Set<string>();
  const latestTempoRecordBySongId = new Map<
    string,
    { startedAt: string; updatedAt: string; bpm: number }
  >();

  for (const record of mergedRecords) {
    if (!record.deleted && record.activity.type === 'song') {
      const songId = record.activity.songId;
      songIds.add(songId);

      let bpm: number | null = null;
      if (record.tempoSegments.length > 0) {
        const lastSeg = record.tempoSegments[record.tempoSegments.length - 1];
        if (lastSeg) {
          bpm = lastSeg.bpm;
        }
      } else {
        const candidates = [
          record.bestTempos.perfect,
          record.bestTempos.clean,
          record.bestTempos.sloppy,
        ].filter((v): v is number => typeof v === 'number');
        if (candidates.length > 0) {
          bpm = Math.max(...candidates);
        }
      }

      if (bpm !== null) {
        const prev = latestTempoRecordBySongId.get(songId);
        if (
          !prev ||
          record.startedAt > prev.startedAt ||
          (record.startedAt === prev.startedAt && record.updatedAt > prev.updatedAt)
        ) {
          latestTempoRecordBySongId.set(songId, {
            startedAt: record.startedAt,
            updatedAt: record.updatedAt,
            bpm,
          });
        }
      }
    }
  }

  const lastPractisedBpmBySongId: Record<string, number> = {};
  for (const [songId, entry] of latestTempoRecordBySongId.entries()) {
    lastPractisedBpmBySongId[songId] = entry.bpm;
  }

  return { songIds, lastPractisedBpmBySongId };
}

export async function scanPracticeHistory(libraryPath: string): Promise<{
  records: PracticeRecord[];
  songIds: Set<string>;
  lastPractisedBpmBySongId: Record<string, number>;
  damaged: DamagedFileReport[];
  newerVersion: number | null;
}> {
  const allValidRecords: PracticeRecord[] = [];
  const damaged: DamagedFileReport[] = [];
  let newerVersion: number | null = null;

  let sessionsDir: string;
  try {
    sessionsDir = await resolveLibraryPath(libraryPath, ['sessions']);
  } catch (err) {
    damaged.push({
      relativePath: 'sessions',
      reason: isLibraryPathError(err)
        ? 'Symbolic link is not allowed inside the library'
        : err instanceof Error
          ? err.message
          : 'Invalid sessions folder',
    });
    return {
      records: [],
      songIds: new Set(),
      lastPractisedBpmBySongId: {},
      damaged,
      newerVersion,
    };
  }

  let deviceDirs: string[];
  try {
    deviceDirs = await fs.readdir(sessionsDir);
  } catch (err) {
    if (!isMissingError(err)) damaged.push(describeUnreadableFolder('sessions', err));
    return {
      records: [],
      songIds: new Set(),
      lastPractisedBpmBySongId: {},
      damaged,
      newerVersion,
    };
  }

  for (const deviceDir of deviceDirs) {
    let devicePath: string;
    try {
      devicePath = await resolveLibraryPath(libraryPath, ['sessions', deviceDir]);
    } catch (err) {
      damaged.push({
        relativePath: toPosixRelativePath('sessions', deviceDir),
        reason: isLibraryPathError(err)
          ? 'Symbolic link is not allowed inside the library'
          : err instanceof Error
            ? err.message
            : 'Invalid session folder',
      });
      continue;
    }
    let stat;
    try {
      stat = await fs.lstat(devicePath);
    } catch (err) {
      if (!isMissingError(err)) {
        damaged.push(
          describeUnreadableFolder(toPosixRelativePath('sessions', deviceDir), err)
        );
      }
      continue;
    }
    if (!stat.isDirectory()) continue;

    let files: string[];
    try {
      files = await fs.readdir(devicePath);
    } catch (err) {
      if (!isMissingError(err)) {
        damaged.push(
          describeUnreadableFolder(toPosixRelativePath('sessions', deviceDir), err)
        );
      }
      continue;
    }
    for (const fileName of files.filter((f) => f.endsWith('.jsonl'))) {
      const relPath = toPosixRelativePath('sessions', deviceDir, fileName);
      let text: string;
      try {
        text = await readLibraryFileText(libraryPath, ['sessions', deviceDir, fileName]);
      } catch (err) {
        damaged.push({
          relativePath: relPath,
          reason: isLibraryPathError(err)
            ? 'Symbolic link is not allowed inside the library'
            : err instanceof Error
              ? err.message
              : 'Unreadable log file',
        });
        continue;
      }

      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]?.trim();
        if (!line) continue;
        try {
          const rawJson: unknown = JSON.parse(line);
          const newer = detectNewerSchemaVersion(rawJson);
          if (newer !== null) {
            newerVersion = Math.max(newerVersion ?? 0, newer);
            continue;
          }
          const parsed = PracticeRecordSchema.safeParse(rawJson);
          if (!parsed.success) {
            damaged.push({
              relativePath: `${relPath}:${i + 1}`,
              reason: 'Invalid practice record',
            });
            continue;
          }
          allValidRecords.push(parsed.data);
        } catch {
          damaged.push({
            relativePath: `${relPath}:${i + 1}`,
            reason: 'Corrupt JSONL line',
          });
        }
      }
    }
  }

  const merged = mergePracticeRecords(allValidRecords);
  const { songIds, lastPractisedBpmBySongId } = deriveHistorySummaries(merged);

  return { records: merged, songIds, lastPractisedBpmBySongId, damaged, newerVersion };
}
