import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { RecoverySnapshot } from '../../core/practiceTracker';
import {
  PracticeRecordSchema,
  RecoverySnapshotSchema,
  type PracticeRecord,
} from '../../core/schemas';
import { writeJsonAtomic } from './atomicWrite';

const LEGACY_RECOVERY_FILENAME = 'recovery.json';
const PENDING_QUEUE_FILENAME = 'pending-practice.json';

const PendingEntrySchema = z.object({
  libraryPath: z.string().min(1),
  record: PracticeRecordSchema,
  queuedAt: z.string().datetime(),
});
export type PendingPracticeEntry = z.infer<typeof PendingEntrySchema>;

function makeCorruptSuffix(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${stamp}-${suffix}`;
}

export class LocalPracticeStore {
  private readonly userDataDir: string;
  private readonly legacyRecoveryPath: string;
  private readonly pendingQueuePath: string;

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir;
    this.legacyRecoveryPath = path.join(userDataDir, LEGACY_RECOVERY_FILENAME);
    this.pendingQueuePath = path.join(userDataDir, PENDING_QUEUE_FILENAME);
  }

  private getRecoveryPathForLibrary(libraryPath: string): string {
    const normalized = path.resolve(libraryPath);
    const hash = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
    return path.join(this.userDataDir, `recovery-${hash}.json`);
  }

  private async readRecoveryFile(filePath: string): Promise<RecoverySnapshot | null> {
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      const res = RecoverySnapshotSchema.safeParse(parsed);
      return res.success ? res.data : null;
    } catch {
      return null;
    }
  }

  async loadRecovery(libraryPath?: string): Promise<RecoverySnapshot | null> {
    if (libraryPath) {
      const normalized = path.resolve(libraryPath);
      const perLibrary = await this.readRecoveryFile(this.getRecoveryPathForLibrary(normalized));
      if (perLibrary && path.resolve(perLibrary.libraryPath) === normalized) {
        return perLibrary;
      }
      const legacy = await this.readRecoveryFile(this.legacyRecoveryPath);
      if (legacy && path.resolve(legacy.libraryPath) === normalized) {
        return legacy;
      }
      return null;
    }
    return this.readRecoveryFile(this.legacyRecoveryPath);
  }

  async saveRecovery(snapshot: RecoverySnapshot): Promise<void> {
    const validated = RecoverySnapshotSchema.parse(snapshot);
    const targetPath = this.getRecoveryPathForLibrary(validated.libraryPath);
    await writeJsonAtomic(targetPath, validated);
  }

  async clearRecovery(libraryPath?: string): Promise<void> {
    if (libraryPath) {
      const normalized = path.resolve(libraryPath);
      await fs.unlink(this.getRecoveryPathForLibrary(normalized)).catch(() => {});
      const legacy = await this.readRecoveryFile(this.legacyRecoveryPath);
      if (legacy && path.resolve(legacy.libraryPath) === normalized) {
        await fs.unlink(this.legacyRecoveryPath).catch(() => {});
      }
      return;
    }
    await fs.unlink(this.legacyRecoveryPath).catch(() => {});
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

  async getPendingCount(libraryPath?: string): Promise<number> {
    const entries = await this.loadPendingEntries();
    if (!libraryPath) return entries.length;
    const normalized = path.resolve(libraryPath);
    return entries.filter((e) => path.resolve(e.libraryPath) === normalized).length;
  }

  async enqueuePending(libraryPath: string, records: readonly PracticeRecord[]): Promise<number> {
    const normalizedPath = path.resolve(libraryPath);
    const existing = await this.loadPendingEntries();
    const byKey = new Map<string, PendingPracticeEntry>();

    for (const entry of existing) {
      const key = `${path.resolve(entry.libraryPath)}::${entry.record.id}::${entry.record.revision}`;
      byKey.set(key, entry);
    }

    const nowIso = new Date().toISOString();
    for (const rec of records) {
      const validated = PracticeRecordSchema.parse(rec);
      const key = `${normalizedPath}::${validated.id}::${validated.revision}`;
      byKey.set(key, {
        libraryPath: normalizedPath,
        record: validated,
        queuedAt: nowIso,
      });
    }

    const nextEntries = Array.from(byKey.values());
    await writeJsonAtomic(this.pendingQueuePath, {
      schemaVersion: 1,
      entries: nextEntries,
    });
    return nextEntries.filter((e) => path.resolve(e.libraryPath) === normalizedPath).length;
  }

  async removePending(
    libraryPath: string,
    writtenKeys: ReadonlySet<string>
  ): Promise<PendingPracticeEntry[]> {
    const normalizedPath = path.resolve(libraryPath);
    const existing = await this.loadPendingEntries();
    const remaining = existing.filter((entry) => {
      if (path.resolve(entry.libraryPath) !== normalizedPath) return true;
      const key = `${entry.record.id}::${entry.record.revision}`;
      return !writtenKeys.has(key);
    });

    if (remaining.length === 0) {
      await fs.unlink(this.pendingQueuePath).catch(() => {});
    } else {
      await writeJsonAtomic(this.pendingQueuePath, {
        schemaVersion: 1,
        entries: remaining,
      });
    }
    return remaining;
  }
}
