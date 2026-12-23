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

const RECOVERY_FILENAME = 'recovery.json';
const PENDING_QUEUE_FILENAME = 'pending-practice.json';

const PendingEntrySchema = z.object({
  libraryPath: z.string().min(1),
  record: PracticeRecordSchema,
  queuedAt: z.string().datetime(),
});
export type PendingPracticeEntry = z.infer<typeof PendingEntrySchema>;

const PendingQueueFileSchema = z.object({
  schemaVersion: z.literal(1),
  entries: z.array(PendingEntrySchema).default([]),
});

export class LocalPracticeStore {
  private readonly recoveryPath: string;
  private readonly pendingQueuePath: string;

  constructor(userDataDir: string) {
    this.recoveryPath = path.join(userDataDir, RECOVERY_FILENAME);
    this.pendingQueuePath = path.join(userDataDir, PENDING_QUEUE_FILENAME);
  }

  async loadRecovery(): Promise<RecoverySnapshot | null> {
    try {
      const raw = await fs.readFile(this.recoveryPath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      const res = RecoverySnapshotSchema.safeParse(parsed);
      return res.success ? res.data : null;
    } catch {
      return null;
    }
  }

  async saveRecovery(snapshot: RecoverySnapshot): Promise<void> {
    const validated = RecoverySnapshotSchema.parse(snapshot);
    await writeJsonAtomic(this.recoveryPath, validated);
  }

  async clearRecovery(): Promise<void> {
    await fs.unlink(this.recoveryPath).catch(() => {});
  }

  async loadPendingEntries(): Promise<PendingPracticeEntry[]> {
    try {
      const raw = await fs.readFile(this.pendingQueuePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      const res = PendingQueueFileSchema.safeParse(parsed);
      return res.success ? res.data.entries : [];
    } catch {
      return [];
    }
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
