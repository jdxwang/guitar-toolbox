import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SavePracticeRecordInput } from '../../src/core/ipc';
import {
  extractDraftsFromRecovery,
  PracticeTimerEngine,
  type RecoverySnapshot,
} from '../../src/core/practiceTracker';
import type { LibraryRef, PracticeRecord } from '../../src/core/schemas';
import { LibraryStore } from '../../src/main/storage/libraryStore';
import { PracticeRecordConflictError } from '../../src/main/storage/practiceLog';
import { LocalPracticeStore } from '../../src/main/storage/localPracticeStore';
import {
  makeFileUnreadable,
  makeFolderUnreadable,
  restoreFileAccess,
  restoreFolderAccess,
} from '../helpers/platformFs';

const T0 = Date.parse('2026-12-23T12:00:00Z');
const NOW_ISO = '2026-12-23T12:00:00.000Z';

function makeInput(patch: Partial<SavePracticeRecordInput> = {}): SavePracticeRecordInput {
  return {
    id: 'rec-1',
    groupId: 'grp-1',
    source: 'timer',
    activity: { type: 'exercise', name: 'Spider walk' },
    startedAt: NOW_ISO,
    localDate: '2026-12-23',
    activeSeconds: 60,
    tempoSegments: [],
    bestTempos: { perfect: null, clean: null, sloppy: null },
    comment: '',
    ...patch,
  };
}

function makeSnapshot(library: { libraryId?: string; libraryPath: string }): RecoverySnapshot {
  return {
    schemaVersion: 1,
    ...library,
    savedAt: NOW_ISO,
    groupId: 'grp-1',
    completedDrafts: [],
    currentDraft: {
      id: 'draft-1',
      groupId: 'grp-1',
      activity: { type: 'exercise', name: 'Spider walk' },
      startedAt: NOW_ISO,
      localDate: '2026-12-23',
      activeMs: 5000,
      tempoMsByBpm: {},
      tempoOrder: [],
    },
  };
}

describe('Data safety follow-up', () => {
  let tmpRoot: string;
  let libraryDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-safety-followup-'));
    libraryDir = path.join(tmpRoot, 'Library');
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  describe('saving a record that is already on disk', () => {
    const logPath = () => path.join(libraryDir, 'sessions', 'device-a', '2026-12.jsonl');
    const readLines = async () => (await fs.readFile(logPath(), 'utf8')).trim().split('\n');

    it('writes an identical retry only once, even when it was rebuilt later', async () => {
      const store = new LibraryStore('device-a');
      await store.open(libraryDir, { disableAutoRefresh: true });
      await store.appendPracticeRecords(store.buildNewPracticeRecords([makeInput()]));
      const retry = store
        .buildNewPracticeRecords([makeInput()])
        .map((r) => ({ ...r, updatedAt: '2030-01-01T00:00:00.000Z' }));
      await store.appendPracticeRecords(retry);
      expect(await readLines()).toHaveLength(1);
      await store.close();
    });

    it('reports different content and writes nothing, in any month', async () => {
      const store = new LibraryStore('device-a');
      await store.open(libraryDir, { disableAutoRefresh: true });
      await store.appendPracticeRecords(store.buildNewPracticeRecords([makeInput()]));

      const batch = store.buildNewPracticeRecords([
        makeInput({ id: 'rec-nov', localDate: '2026-11-30' }),
        makeInput({ activeSeconds: 1800 }),
      ]);
      const error: unknown = await store.appendPracticeRecords(batch).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PracticeRecordConflictError);
      expect([...(error as PracticeRecordConflictError).conflictingKeys]).toEqual(['rec-1::1']);

      expect(await fs.readdir(path.dirname(logPath()))).toEqual(['2026-12.jsonl']);
      expect(await readLines()).toHaveLength(1);
      expect(store.getState()!.practiceRecords.map((r) => r.activeSeconds)).toEqual([60]);
      await store.close();
    });
  });

  describe('queued practice and recovery files', () => {
    const original: LibraryRef = { libraryId: 'lib-a', libraryPath: path.resolve('/old/Library') };
    const moved: LibraryRef = { libraryId: 'lib-a', libraryPath: path.resolve('/new/Library') };
    const impostor: LibraryRef = { libraryId: 'lib-b', libraryPath: original.libraryPath };
    let local: LocalPracticeStore;
    let records: PracticeRecord[];
    const pendingCount = async (library: LibraryRef) =>
      (await local.getPendingStatus(library)).pendingCount;

    beforeEach(async () => {
      const store = new LibraryStore('device-a');
      await store.open(libraryDir, { disableAutoRefresh: true });
      records = store.buildNewPracticeRecords([makeInput()]);
      await store.close();
      local = new LocalPracticeStore(tmpRoot);
    });

    it('follow a library that moved, and ignore another library at the old path', async () => {
      await local.enqueuePending(original, records);
      await local.saveRecovery(makeSnapshot(original));

      expect(await pendingCount(impostor)).toBe(0);
      expect(await local.loadRecovery(impostor)).toBeNull();
      await local.clearRecovery(impostor);
      await local.removeReplaced(impostor, records);

      expect(await pendingCount(moved)).toBe(1);
      expect((await local.loadRecovery(moved))?.groupId).toBe('grp-1');

      // Queueing the same record again from the new path must not duplicate it
      await local.enqueuePending(moved, records);
      expect(await pendingCount(moved)).toBe(1);
      await local.removeReplaced(moved, records);
      await local.clearRecovery(moved);
      expect(await local.loadPendingEntries()).toEqual([]);
      expect(await local.loadRecovery(original)).toBeNull();
    });

    it('still match by path when they were saved without a library ID', async () => {
      await fs.writeFile(
        path.join(tmpRoot, 'pending-practice.json'),
        JSON.stringify({
          schemaVersion: 1,
          entries: [
            { libraryPath: original.libraryPath, record: records[0], queuedAt: NOW_ISO },
          ],
        })
      );
      await local.saveRecovery(makeSnapshot({ libraryPath: original.libraryPath }));

      expect(await pendingCount(moved)).toBe(0);
      expect(await local.loadRecovery(moved)).toBeNull();
      expect(await pendingCount(original)).toBe(1);
      expect((await local.loadRecovery(original))?.groupId).toBe('grp-1');

      await local.enqueuePending(original, records);
      expect(await pendingCount(original)).toBe(1);
      await local.clearRecovery(original);
      expect(await local.loadRecovery(original)).toBeNull();
    });

    it('reports and quarantines damaged recovery snapshots, keeps unreadable ones in place, and still checks remaining candidates', async () => {
      await local.saveRecovery(makeSnapshot(original));
      const idFile = (await fs.readdir(tmpRoot)).find((name) => name.startsWith('recovery-'));
      expect(idFile).toBeTruthy();
      const idFilePath = path.join(tmpRoot, idFile!);

      // Damaged JSON throws once, renames to .corrupt-..., and does not repeat on the next load
      await fs.writeFile(idFilePath, '{not valid json', 'utf8');
      await expect(local.loadRecovery(original)).rejects.toThrow(/damaged/i);
      await expect(fs.access(idFilePath)).rejects.toThrow();
      const corruptCopies = (await fs.readdir(tmpRoot)).filter((n) => n.includes('.corrupt-'));
      expect(corruptCopies).toHaveLength(1);
      expect(await local.loadRecovery(original)).toBeNull();

      // Legacy recovery.json with invalid schema is reported once, quarantined, and does not poison other libraries
      const legacyPath = path.join(tmpRoot, 'recovery.json');
      await fs.writeFile(legacyPath, JSON.stringify({ schemaVersion: 1 }), 'utf8');
      await expect(local.loadRecovery(original)).rejects.toThrow(/damaged/i);
      await expect(fs.access(legacyPath)).rejects.toThrow();
      expect(await local.loadRecovery(impostor)).toBeNull();

      // If an earlier candidate is damaged and a later candidate is valid, the valid snapshot still loads
      await fs.writeFile(idFilePath, '{broken', 'utf8');
      await local.saveRecovery(makeSnapshot({ libraryPath: original.libraryPath }));
      expect((await local.loadRecovery(original))?.groupId).toBe('grp-1');
      await expect(fs.access(idFilePath)).rejects.toThrow();
      await local.clearRecovery(original);

      // An unreadable file (e.g. locked/EACCES) throws without being renamed and loads once readable again
      await local.saveRecovery(makeSnapshot(original));
      await makeFileUnreadable(idFilePath);
      try {
        await expect(local.loadRecovery(original)).rejects.toThrow();
        await fs.access(idFilePath);
      } finally {
        await restoreFileAccess(idFilePath);
      }
      expect((await local.loadRecovery(original))?.groupId).toBe('grp-1');
    });

    it('drop queued copies that a saved record replaces, but not newer ones', async () => {
      const at = (id: string, revision: number) => ({ ...records[0]!, id, revision });
      await local.enqueuePending(original, [at('rec-1', 2), at('rec-1', 3), at('rec-2', 2)]);
      await local.enqueuePending(impostor, [at('rec-1', 2)]);
      await local.removeReplaced(original, [at('rec-1', 2)]);
      const left = await local.loadPendingForLibrary(original);
      expect(left.map((e) => [e.record.id, e.record.revision])).toEqual([
        ['rec-1', 3],
        ['rec-2', 2],
      ]);
      expect(await pendingCount(impostor)).toBe(1);
    });

    it('keep conflicts until they are discarded, without retrying them', async () => {
      const other = { ...records[0]!, id: 'rec-2' };
      await local.enqueuePending(original, [records[0]!, other]);
      await local.markConflicts(original, records);

      // Also after a restart
      const reopened = new LocalPracticeStore(tmpRoot);
      expect(await reopened.getPendingStatus(original)).toEqual({
        pendingCount: 1,
        conflicts: records,
      });
      expect((await reopened.loadPendingForLibrary(original)).map((e) => e.record.id)).toEqual([
        'rec-2',
      ]);

      // Only conflicts can be discarded
      await reopened.discardConflicts(original, [records[0]!, other]);
      expect(await reopened.getPendingStatus(original)).toEqual({ pendingCount: 1, conflicts: [] });
    });

    it('keep every change when several are made at once', async () => {
      const make = (id: string) => ({ ...records[0]!, id });
      await local.enqueuePending(original, [make('rec-a')]);
      await Promise.all([
        local.enqueuePending(original, [make('rec-b')]),
        local.removeReplaced(original, [make('rec-a')]),
        local.enqueuePending(original, [make('rec-c')]),
      ]);
      const left = await local.loadPendingForLibrary(original);
      expect(left.map((e) => e.record.id)).toEqual(['rec-b', 'rec-c']);
    });
  });

  describe('unreadable folders', () => {
    it.each(['songs', 'documents', 'sessions', 'sessions/device-a'])(
      'reports %s instead of treating it as empty',
      async (relativePath) => {
        const store = new LibraryStore('device-a');
        await store.open(libraryDir, { disableAutoRefresh: true });
        await store.appendPracticeRecords(store.buildNewPracticeRecords([makeInput()]));
        await store.close();

        const folder = path.join(libraryDir, ...relativePath.split('/'));
        await makeFolderUnreadable(folder);
        try {
          const result = await store.open(libraryDir, { disableAutoRefresh: true });
          if (result.status !== 'opened') throw new Error(`expected opened: ${result.status}`);
          expect(result.state.damagedFiles).toEqual([
            expect.objectContaining({ relativePath, isFolder: true }),
          ]);
        } finally {
          await restoreFolderAccess(folder);
          await store.close();
        }
      }
    );

    it('does not report folders that are only missing', async () => {
      const store = new LibraryStore('device-a');
      await store.open(libraryDir, { disableAutoRefresh: true });
      await store.close();
      await fs.rm(path.join(libraryDir, 'sessions'), { recursive: true });
      const result = await store.open(libraryDir, { disableAutoRefresh: true });
      expect(result.status === 'opened' && result.state.damagedFiles).toEqual([]);
      await store.close();
    });

    it('refuses to delete a song when a practice log or folder cannot be read', async () => {
      const store = new LibraryStore('device-a');
      await store.open(libraryDir, { disableAutoRefresh: true });
      await store.close();
      await fs.writeFile(
        path.join(libraryDir, 'songs', 'song-1.json'),
        JSON.stringify({
          schemaVersion: 1,
          id: 'song-1',
          title: 'Practised Song',
          artist: '',
          attachments: [
            { id: 'att-1', type: 'pdf', documentId: 'doc-1', startPage: 1, endPage: 1 },
          ],
          updatedAt: NOW_ISO,
        })
      );
      await store.open(libraryDir, { disableAutoRefresh: true });
      await store.appendPracticeRecords(
        store.buildNewPracticeRecords([
          makeInput({ activity: { type: 'song', songId: 'song-1', sectionId: null } }),
        ])
      );

      const logPath = path.join(libraryDir, 'sessions', 'device-a', '2026-12.jsonl');
      await makeFileUnreadable(logPath);
      try {
        await expect(store.deleteSong('song-1')).rejects.toThrow(/could not be read/);
      } finally {
        await restoreFileAccess(logPath);
      }

      const sessionsDir = path.join(libraryDir, 'sessions');
      await makeFolderUnreadable(sessionsDir);
      try {
        await expect(store.deleteSong('song-1')).rejects.toThrow(/could not be read/);
      } finally {
        await restoreFolderAccess(sessionsDir);
      }

      expect(store.getState()!.songIdsWithHistory).toEqual(['song-1']);
      await fs.access(path.join(libraryDir, 'songs', 'song-1.json'));
      await store.close();
    });
  });

  describe('0-second drafts', () => {
    const song = (songId: string) => ({ type: 'song' as const, songId, sectionId: null });

    it('are left out when finishing and when recovering', () => {
      const engine = new PracticeTimerEngine();
      engine.start(song('practised'), T0, null);
      engine.pause(T0 + 30_000);
      engine.switchActivity(song('only-clicked'), T0 + 40_000);

      const snapshot = engine.exportRecoverySnapshot(
        { libraryId: 'lib-a', libraryPath: '/lib' },
        T0 + 41_000
      )!;
      for (const drafts of [extractDraftsFromRecovery(snapshot), engine.stop(T0 + 50_000)]) {
        expect(drafts.map((d) => [d.activity, d.activeSeconds])).toEqual([[song('practised'), 30]]);
      }
    });

    it('leave nothing to save when every draft is empty', () => {
      const engine = new PracticeTimerEngine();
      engine.start(song('a'), T0, null);
      expect(engine.stop(T0 + 400)).toEqual([]);
      expect(engine.getStatus()).toBe('idle');
    });
  });
});
