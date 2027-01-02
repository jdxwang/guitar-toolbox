import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PracticeRecord } from '../../src/core/schemas';
import {
  discardPracticeConflicts,
  flushPendingPractice,
  getPendingPracticeStatus,
  saveOrQueuePracticeRecords,
  type PracticeLibraryState,
  type PracticeLibraryStore,
  type PracticePendingStore,
} from '../../src/main/practiceQueue';
import { getPracticeRecordKey, PracticeRecordConflictError } from '../../src/main/storage/libraryStore';
import { LocalPracticeStore } from '../../src/main/storage/localPracticeStore';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

function makeRecord(overrides: Partial<PracticeRecord> = {}): PracticeRecord {
  return {
    schemaVersion: 1,
    id: 'rec-1',
    revision: 1,
    deleted: false,
    groupId: 'grp-1',
    deviceId: 'dev-1',
    source: 'timer',
    activity: { type: 'song', songId: 'song-1', sectionId: null },
    startedAt: '2026-05-01T10:00:00.000Z',
    localDate: '2026-05-01',
    activeSeconds: 300,
    tempoSegments: [{ bpm: 120, seconds: 300 }],
    bestTempos: { perfect: null, clean: 120, sloppy: null },
    comment: '',
    updatedAt: '2026-05-01T10:05:00.000Z',
    ...overrides,
  };
}

function makeFakeLibraryStore(
  initialState: PracticeLibraryState | null,
  appendImpl: (records: PracticeRecord[]) => Promise<PracticeRecord[]>
): PracticeLibraryStore & { state: PracticeLibraryState | null } {
  const fake = {
    state: initialState,
    getState: () => fake.state,
    buildNewPracticeRecords: () => [],
    buildUpdatedPracticeRecord: () => makeRecord(),
    buildDeletedPracticeRecord: () => makeRecord({ deleted: true }),
    appendPracticeRecords: appendImpl,
  };
  return fake;
}

function makeState(
  libraryPath: string,
  overrides: Partial<PracticeLibraryState> = {}
): PracticeLibraryState {
  return {
    meta: {
      schemaVersion: 1,
      libraryId: 'lib-1',
      createdAt: '2026-05-01T00:00:00.000Z',
    },
    libraryPath,
    practiceRecords: [],
    lastPractisedBpmBySongId: {},
    songIdsWithHistory: [],
    ...overrides,
  };
}

describe('practiceQueue', () => {
  it('saves records directly and returns updated summaries', async () => {
    const userData = await makeTempDir('gt-pq-saved-');
    const localPractice = new LocalPracticeStore(userData);
    const rec = makeRecord({ id: 'rec-1', tempoSegments: [{ bpm: 132, seconds: 300 }] });
    const store = makeFakeLibraryStore(makeState('/tmp/lib'), async (records) => {
      store.state = makeState('/tmp/lib', {
        practiceRecords: records,
        lastPractisedBpmBySongId: { 'song-1': 132 },
        songIdsWithHistory: ['song-1'],
      });
      return records;
    });

    const result = await saveOrQueuePracticeRecords(store, localPractice, [rec]);
    expect(result).toEqual({
      status: 'saved',
      records: [rec],
      lastPractisedBpmBySongId: { 'song-1': 132 },
      songIdsWithHistory: ['song-1'],
      pendingCount: 0,
      conflicts: [],
    });
  });

  it('queues records locally when the library is unreachable', async () => {
    const userData = await makeTempDir('gt-pq-queued-');
    const localPractice = new LocalPracticeStore(userData);
    const existing = makeRecord({ id: 'rec-old' });
    const rec = makeRecord({ id: 'rec-new' });
    const store = makeFakeLibraryStore(
      makeState('/tmp/lib', { practiceRecords: [existing] }),
      async () => {
        throw new Error('EACCES: drive disconnected');
      }
    );

    const result = await saveOrQueuePracticeRecords(store, localPractice, [rec]);
    expect(result).toEqual({
      status: 'queued',
      records: [existing],
      pendingCount: 1,
      conflicts: [],
      errorMessage: 'EACCES: drive disconnected',
    });

    const pending = await getPendingPracticeStatus(store, localPractice);
    expect(pending).toEqual({ pendingCount: 1, conflicts: [] });
  });

  it('rethrows conflicts on save without queueing', async () => {
    const userData = await makeTempDir('gt-pq-conflict-');
    const localPractice = new LocalPracticeStore(userData);
    const rec = makeRecord({ id: 'rec-1', revision: 2 });
    const store = makeFakeLibraryStore(makeState('/tmp/lib'), async () => {
      throw new PracticeRecordConflictError(new Set([getPracticeRecordKey(rec)]));
    });

    await expect(saveOrQueuePracticeRecords(store, localPractice, [rec])).rejects.toBeInstanceOf(
      PracticeRecordConflictError
    );

    const pending = await getPendingPracticeStatus(store, localPractice);
    expect(pending).toEqual({ pendingCount: 0, conflicts: [] });
  });

  it('still counts as saved when queue cleanup fails after a successful save', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const rec = makeRecord({ id: 'rec-1' });
    const store = makeFakeLibraryStore(makeState('/tmp/lib'), async (records) => {
      store.state = makeState('/tmp/lib', {
        practiceRecords: records,
        lastPractisedBpmBySongId: { 'song-1': 110 },
        songIdsWithHistory: ['song-1'],
      });
      return records;
    });
    const brokenQueue: PracticePendingStore = {
      enqueuePending: vi.fn(),
      removeReplaced: vi.fn().mockRejectedValue(new Error('disk full')),
      getPendingStatus: vi.fn().mockRejectedValue(new Error('disk full')),
      discardConflicts: vi.fn(),
      loadPendingForLibrary: vi.fn(),
      markConflicts: vi.fn(),
    };

    const result = await saveOrQueuePracticeRecords(store, brokenQueue, [rec]);
    expect(result).toEqual({
      status: 'saved',
      records: [rec],
      lastPractisedBpmBySongId: { 'song-1': 110 },
      songIdsWithHistory: ['song-1'],
      pendingCount: 0,
      conflicts: [],
    });
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
  });

  it('partly retries pending records when some conflict and saves the rest', async () => {
    const userData = await makeTempDir('gt-pq-partial-');
    const localPractice = new LocalPracticeStore(userData);
    const conflictRec = makeRecord({ id: 'rec-conflict', revision: 2 });
    const cleanRec = makeRecord({
      id: 'rec-clean',
      revision: 1,
      activity: { type: 'song', songId: 'song-2', sectionId: null },
    });
    const libRef = { libraryId: 'lib-1', libraryPath: '/tmp/lib' };
    await localPractice.enqueuePending(libRef, [conflictRec, cleanRec]);

    const conflictKey = getPracticeRecordKey(conflictRec);
    const appendedCalls: PracticeRecord[][] = [];
    const store = makeFakeLibraryStore(makeState('/tmp/lib'), async (records) => {
      appendedCalls.push(records);
      if (records.some((r) => getPracticeRecordKey(r) === conflictKey)) {
        throw new PracticeRecordConflictError(new Set([conflictKey]));
      }
      store.state = makeState('/tmp/lib', {
        practiceRecords: records,
        lastPractisedBpmBySongId: { 'song-2': 140 },
        songIdsWithHistory: ['song-2'],
      });
      return records;
    });

    const flushResult = await flushPendingPractice(store, localPractice);
    expect(appendedCalls).toHaveLength(2);
    expect(flushResult.flushedCount).toBe(1);
    expect(flushResult.pendingCount).toBe(0);
    expect(flushResult.conflicts).toHaveLength(1);
    expect(flushResult.conflicts[0]?.id).toBe('rec-conflict');
    expect(flushResult.practiceRecords).toEqual([cleanRec]);
    expect(flushResult.lastPractisedBpmBySongId).toEqual({ 'song-2': 140 });
    expect(flushResult.songIdsWithHistory).toEqual(['song-2']);

    const afterDiscard = await discardPracticeConflicts(store, localPractice, [
      { id: conflictRec.id, revision: conflictRec.revision },
    ]);
    expect(afterDiscard).toEqual({ pendingCount: 0, conflicts: [] });
  });

  it('keeps pending records queued when library is still unreachable on flush', async () => {
    const userData = await makeTempDir('gt-pq-unreachable-');
    const localPractice = new LocalPracticeStore(userData);
    const rec = makeRecord({ id: 'rec-1' });
    await localPractice.enqueuePending({ libraryId: 'lib-1', libraryPath: '/tmp/lib' }, [rec]);

    const store = makeFakeLibraryStore(makeState('/tmp/lib'), async () => {
      throw new Error('ENOENT: network drive offline');
    });

    const flushResult = await flushPendingPractice(store, localPractice);
    expect(flushResult).toEqual({
      flushedCount: 0,
      pendingCount: 1,
      conflicts: [],
      errorMessage: 'ENOENT: network drive offline',
    });
  });

  it('handles no open library cleanly', async () => {
    const userData = await makeTempDir('gt-pq-nolib-');
    const localPractice = new LocalPracticeStore(userData);
    const store = makeFakeLibraryStore(null, async () => []);

    await expect(
      saveOrQueuePracticeRecords(store, localPractice, [makeRecord()])
    ).rejects.toThrow('No library is currently open.');
    await expect(
      discardPracticeConflicts(store, localPractice, [{ id: 'rec-1', revision: 1 }])
    ).rejects.toThrow('No library is currently open.');
    expect(await getPendingPracticeStatus(store, localPractice)).toEqual({
      pendingCount: 0,
      conflicts: [],
    });
    expect(await flushPendingPractice(store, localPractice)).toEqual({
      flushedCount: 0,
      pendingCount: 0,
      conflicts: [],
    });
  });
});
