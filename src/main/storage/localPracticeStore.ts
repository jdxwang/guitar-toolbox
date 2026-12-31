import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { PendingPracticeStatus, PracticeRecordVersion } from '../../core/ipc';
import type { RecoverySnapshot } from '../../core/practiceTracker';
import {
  PracticeRecordSchema,
  RecoverySnapshotSchema,
  SafeIdSchema,
  type LibraryRef,
  type PracticeRecord,
} from '../../core/schemas';
import { writeJsonAtomic } from './atomicWrite';

const LEGACY_RECOVERY_FILENAME = 'recovery.json';
const PENDING_QUEUE_FILENAME = 'pending-practice.json';

const PendingEntrySchema = z.object({
  // Missing in entries from v0.3.2 and earlier, which are matched by path instead
  libraryId: SafeIdSchema.optional(),
  libraryPath: z.string().min(1),
  record: PracticeRecordSchema,
  queuedAt: z.string().datetime(),
  // Set once the library holds a different version, which retrying can't resolve
  conflict: z.literal(true).optional(),
});
export type PendingPracticeEntry = z.infer<typeof PendingEntrySchema>;

function isSameVersion(a: PracticeRecordVersion, b: PracticeRecordVersion): boolean {
  return a.id === b.id && a.revision === b.revision;
}

/** Matches by library ID, so a moved library still counts. Older data has only a path. */
function belongsToLibrary(
  stored: { libraryId?: string; libraryPath: string },
  library: LibraryRef
): boolean {
  if (stored.libraryId !== undefined) return stored.libraryId === library.libraryId;
  return path.resolve(stored.libraryPath) === path.resolve(library.libraryPath);
}

function makeCorruptSuffix(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${stamp}-${suffix}`;
}

class CorruptRecoveryError extends Error {
  constructor(
    readonly filePath: string,
    cause?: unknown
  ) {
    super(
      `The recovery file (${path.basename(filePath)}) is damaged and could not be read.`,
      cause !== undefined ? { cause } : undefined
    );
    this.name = 'CorruptRecoveryError';
  }
}

export class LocalPracticeStore {
  private readonly userDataDir: string;
  private readonly legacyRecoveryPath: string;
  private readonly pendingQueuePath: string;
  private queueUpdate: Promise<unknown> = Promise.resolve();

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir;
    this.legacyRecoveryPath = path.join(userDataDir, LEGACY_RECOVERY_FILENAME);
    this.pendingQueuePath = path.join(userDataDir, PENDING_QUEUE_FILENAME);
  }

  private getRecoveryFilePath(key: string): string {
    const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
    return path.join(this.userDataDir, `recovery-${hash}.json`);
  }

  /** Every place a library's snapshot may be: by ID, then by path as in v0.3.2 and earlier. */
  private getRecoveryCandidates(library: LibraryRef): string[] {
    return [
      this.getRecoveryFilePath(`id:${library.libraryId}`),
      this.getRecoveryFilePath(path.resolve(library.libraryPath)),
      this.legacyRecoveryPath,
    ];
  }

  private async renameCorruptRecoveryFile(filePath: string): Promise<string> {
    const stem = path.basename(filePath, '.json');
    const backupPath = path.join(this.userDataDir, `${stem}.corrupt-${makeCorruptSuffix()}.json`);
    await fs.rename(filePath, backupPath);
    return backupPath;
  }

  private async readRecoveryFile(filePath: string): Promise<RecoverySnapshot | null> {
    let raw: string;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        return null;
      }
      throw err;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new CorruptRecoveryError(filePath, err);
    }

    const res = RecoverySnapshotSchema.safeParse(parsed);
    if (!res.success) {
      throw new CorruptRecoveryError(filePath);
    }
    return res.data;
  }

  async loadRecovery(library: LibraryRef): Promise<RecoverySnapshot | null> {
    let firstError: unknown = null;
    for (const filePath of this.getRecoveryCandidates(library)) {
      try {
        const snapshot = await this.readRecoveryFile(filePath);
        if (snapshot && belongsToLibrary(snapshot, library)) return snapshot;
      } catch (err) {
        if (err instanceof CorruptRecoveryError) {
          await this.renameCorruptRecoveryFile(err.filePath).catch(() => {});
        }
        if (firstError === null) firstError = err;
      }
    }
    if (firstError !== null) {
      throw firstError;
    }
    return null;
  }

  async saveRecovery(snapshot: RecoverySnapshot): Promise<void> {
    const validated = RecoverySnapshotSchema.parse(snapshot);
    const targetPath = this.getRecoveryFilePath(
      validated.libraryId !== undefined
        ? `id:${validated.libraryId}`
        : path.resolve(validated.libraryPath)
    );
    await writeJsonAtomic(targetPath, validated);
  }

  async clearRecovery(library: LibraryRef): Promise<void> {
    for (const filePath of this.getRecoveryCandidates(library)) {
      try {
        const snapshot = await this.readRecoveryFile(filePath);
        if (snapshot && belongsToLibrary(snapshot, library)) {
          await fs.unlink(filePath).catch(() => {});
        }
      } catch {
        // Ignore unreadable or damaged candidate files when clearing recovery
      }
    }
  }

  private async renameCorruptPendingQueue(): Promise<string> {
    const backupPath = path.join(
      this.userDataDir,
      `pending-practice.corrupt-${makeCorruptSuffix()}.json`
    );
    await fs.rename(this.pendingQueuePath, backupPath);
    return backupPath;
  }

  async loadPendingEntries(): Promise<PendingPracticeEntry[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.pendingQueuePath, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        return [];
      }
      throw err;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      await this.renameCorruptPendingQueue();
      return [];
    }

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      (parsed as { schemaVersion?: unknown }).schemaVersion !== 1 ||
      !Array.isArray((parsed as { entries?: unknown }).entries)
    ) {
      await this.renameCorruptPendingQueue();
      return [];
    }

    const rawEntries = (parsed as { entries: unknown[] }).entries;
    const validEntries: PendingPracticeEntry[] = [];
    let invalidCount = 0;

    for (const item of rawEntries) {
      const res = PendingEntrySchema.safeParse(item);
      if (res.success) {
        validEntries.push(res.data);
      } else {
        invalidCount += 1;
      }
    }

    if (invalidCount > 0) {
      // Preserve the original file before rewriting with only valid entries
      const backupPath = path.join(
        this.userDataDir,
        `pending-practice.corrupt-${makeCorruptSuffix()}.json`
      );
      await fs.writeFile(backupPath, raw, 'utf8');
      await writeJsonAtomic(this.pendingQueuePath, {
        schemaVersion: 1,
        entries: validEntries,
      });
    }

    return validEntries;
  }

  /** Runs queue changes one at a time, so that none overwrites another. */
  private updateQueue<T>(update: () => Promise<T>): Promise<T> {
    const result = this.queueUpdate.then(update);
    this.queueUpdate = result.catch(() => {});
    return result;
  }

  private async writePendingEntries(entries: PendingPracticeEntry[]): Promise<void> {
    if (entries.length === 0) {
      await fs.rm(this.pendingQueuePath, { force: true });
    } else {
      await writeJsonAtomic(this.pendingQueuePath, { schemaVersion: 1, entries });
    }
  }

  private removeEntries(
    library: LibraryRef,
    shouldRemove: (entry: PendingPracticeEntry) => boolean
  ): Promise<void> {
    return this.updateQueue(async () => {
      const existing = await this.loadPendingEntries();
      const remaining = existing.filter((e) => !belongsToLibrary(e, library) || !shouldRemove(e));
      if (remaining.length < existing.length) await this.writePendingEntries(remaining);
    });
  }

  /** Entries that are still worth retrying, so not those marked as conflicts. */
  async loadPendingForLibrary(library: LibraryRef): Promise<PendingPracticeEntry[]> {
    const entries = await this.loadPendingEntries();
    return entries.filter((e) => belongsToLibrary(e, library) && !e.conflict);
  }

  async getPendingStatus(library: LibraryRef): Promise<PendingPracticeStatus> {
    const entries = (await this.loadPendingEntries()).filter((e) => belongsToLibrary(e, library));
    const conflicts = entries.filter((e) => e.conflict).map((e) => e.record);
    return { pendingCount: entries.length - conflicts.length, conflicts };
  }

  async enqueuePending(library: LibraryRef, records: readonly PracticeRecord[]): Promise<void> {
    const queuedAt = new Date().toISOString();
    const added = records.map(
      (rec): PendingPracticeEntry => ({
        libraryId: library.libraryId,
        libraryPath: path.resolve(library.libraryPath),
        record: PracticeRecordSchema.parse(rec),
        queuedAt,
      })
    );
    await this.updateQueue(async () => {
      const kept = (await this.loadPendingEntries()).filter(
        (e) =>
          !belongsToLibrary(e, library) || !added.some((a) => isSameVersion(a.record, e.record))
      );
      await this.writePendingEntries([...kept, ...added]);
    });
  }

  /** Drops entries that these saved records replace: the same version or an older one. */
  removeReplaced(library: LibraryRef, saved: readonly PracticeRecordVersion[]): Promise<void> {
    return this.removeEntries(library, ({ record }) =>
      saved.some((s) => s.id === record.id && s.revision >= record.revision)
    );
  }

  markConflicts(library: LibraryRef, versions: readonly PracticeRecordVersion[]): Promise<void> {
    return this.updateQueue(async () => {
      const entries = await this.loadPendingEntries();
      await this.writePendingEntries(
        entries.map((e) =>
          belongsToLibrary(e, library) && versions.some((v) => isSameVersion(v, e.record))
            ? { ...e, conflict: true as const }
            : e
        )
      );
    });
  }

  /** Discards conflicting entries only, never one that may still be saved. */
  discardConflicts(library: LibraryRef, versions: readonly PracticeRecordVersion[]): Promise<void> {
    return this.removeEntries(
      library,
      (e) => e.conflict === true && versions.some((v) => isSameVersion(v, e.record))
    );
  }
}
