import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUP_MARKER_FILENAME,
  runDailyBackupWithReport,
} from '../../src/main/storage/dailyBackup';
import { LibraryStore } from '../../src/main/storage/libraryStore';
import { LocalPracticeStore } from '../../src/main/storage/localPracticeStore';
import {
  canSymlinkFiles,
  makeFileUnreadable,
  restoreFileAccess,
  symlinkFolder,
} from '../helpers/platformFs';

async function createSamplePdf(filePath: string, pageCount: number, marker = 'test'): Promise<void> {
  const doc = await PDFDocument.create();
  doc.setTitle(marker);
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([300, 400]);
    page.drawText(`${marker} - Page ${i + 1}`, { x: 24, y: 360, size: 14 });
  }
  await fs.writeFile(filePath, await doc.save());
}

describe('Library and practice data durability', () => {
  let tmpRoot: string;
  let libraryDir: string;
  let fixturesDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-durability-'));
    libraryDir = path.join(tmpRoot, 'GuitarLibrary');
    fixturesDir = path.join(tmpRoot, 'fixtures');
    await fs.mkdir(fixturesDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('blocks settings writes when settings.json is unreadable, allows retry, and backs up before reset', async () => {
    const store = new LibraryStore('device-a');
    await store.open(libraryDir, { disableAutoRefresh: true });
    await store.saveCustomTuning({
      name: 'DADGAD',
      notes: ['D', 'A', 'D', 'G', 'A', 'D'],
      writtenShift: 0,
    });
    await store.close();

    const settingsPath = path.join(libraryDir, 'settings.json');
    const originalContent = await fs.readFile(settingsPath, 'utf8');

    // Simulate damaged settings.json
    const corruptContent = '{ "schemaVersion": 1, "customTunings": [';
    await fs.writeFile(settingsPath, corruptContent, 'utf8');

    const reopened = await store.open(libraryDir, { disableAutoRefresh: true });
    expect(reopened.status).toBe('opened');
    if (reopened.status !== 'opened') throw new Error('expected opened');
    expect(reopened.state.settingsError).toBeTruthy();

    // Attempting to save a preset or tuning must be rejected and leave settings.json untouched
    await expect(
      store.saveCustomTuning({
        name: 'Drop D',
        notes: ['D', 'A', 'D', 'G', 'B', 'E'],
        writtenShift: 0,
      })
    ).rejects.toThrow(/settings\.json/i);
    await expect(
      store.saveMetronomePreset({
        name: 'Warmup',
        bpm: 90,
        timeSignature: { beats: 4, unit: 4 },
        beatUnit: 'bottom',
        accents: ['accent', 'normal', 'normal', 'normal'],
        subdivision: 'none',
        countInBars: 0,
        speedTrainer: {
          enabled: false,
          startBpm: 80,
          endBpm: 120,
          stepBpm: 5,
          barsPerStep: 4,
          endBehavior: 'hold',
        },
        mutedBars: { enabled: false, playBars: 2, muteBars: 1 },
        clickSound: 'woodblock',
        accentSound: 'high-woodblock',
      })
    ).rejects.toThrow(/settings\.json/i);
    expect(await fs.readFile(settingsPath, 'utf8')).toBe(corruptContent);

    // Restoring the original file and retrying loads the original custom tuning cleanly
    await fs.writeFile(settingsPath, originalContent, 'utf8');
    const retried = await store.retryLoadSettings();
    expect(retried.settingsError).toBeNull();
    expect(retried.settings.customTunings.map((t) => t.name)).toEqual(['DADGAD']);

    // Now test explicit reset on a damaged file: original is renamed aside first
    await store.close();
    await fs.writeFile(settingsPath, corruptContent, 'utf8');
    await store.open(libraryDir, { disableAutoRefresh: true });
    const resetRes = await store.resetSettings();
    expect(resetRes.state.settingsError).toBeNull();
    expect(resetRes.backupFileName).toBeTruthy();
    const backedUp = await fs.readFile(path.join(libraryDir, resetRes.backupFileName!), 'utf8');
    expect(backedUp).toBe(corruptContent);

    // After reset, saving works again
    const saved = await store.saveCustomTuning({
      name: 'Open G',
      notes: ['D', 'G', 'D', 'G', 'B', 'D'],
      writtenShift: 0,
    });
    expect(saved.map((t) => t.name)).toEqual(['Open G']);
    await store.close();
  });

  it('switches the first computer to read-only after a two-device lock takeover and never forces on reload', async () => {
    const nowMs = Date.now();
    const t0 = new Date(nowMs - 45_000);
    const t30s = new Date(nowMs - 15_000);
    const t45s = new Date(nowMs);

    const deviceA = new LibraryStore('device-a');
    let notifiedReadOnly: string | null = null;
    deviceA.setStateChangeListener((next) => {
      notifiedReadOnly = next.readOnlyReason;
    });

    const openA = await deviceA.open(libraryDir, {
      now: t0,
      disableAutoRefresh: true,
      hostInfo: { hostname: 'MacBook-A', platform: 'darwin' },
    });
    expect(openA.status).toBe('opened');

    // Device B sees the lock, then opens anyway
    const deviceB = new LibraryStore('device-b');
    const lockedB = await deviceB.open(libraryDir, { now: t30s, disableAutoRefresh: true });
    expect(lockedB.status).toBe('locked');
    const forcedB = await deviceB.open(libraryDir, {
      now: t30s,
      force: true,
      disableAutoRefresh: true,
      hostInfo: { hostname: 'Desktop-B', platform: 'win32' },
    });
    expect(forcedB.status).toBe('opened');

    // Device A runs its lock refresh: must detect takeover, become read-only, and preserve Device B's lock
    const refreshStatus = await deviceA.refreshLockOnce(t45s);
    expect(refreshStatus).toBe('lost');
    expect(deviceA.getState()?.readOnlyReason).toContain('Desktop-B');
    expect(notifiedReadOnly).toContain('Desktop-B');

    const lockOnDisk = JSON.parse(await fs.readFile(path.join(libraryDir, 'lock.json'), 'utf8'));
    expect(lockOnDisk.deviceId).toBe('device-b');

    // Device A cannot write anymore
    await expect(
      deviceA.saveCustomTuning({
        name: 'Blocked',
        notes: ['E', 'A', 'D', 'G', 'B', 'E'],
        writtenShift: 0,
      })
    ).rejects.toThrow(/Desktop-B/);

    // Device A reload() must NOT force the lock back
    const reloadRes = await deviceA.reload();
    expect(reloadRes.status).toBe('locked');
    const lockAfterReload = JSON.parse(
      await fs.readFile(path.join(libraryDir, 'lock.json'), 'utf8')
    );
    expect(lockAfterReload.deviceId).toBe('device-b');

    await deviceA.close();
    await deviceB.close();
  });

  it('preserves valid entries in a pending practice queue with one bad entry and backs up corrupt files', async () => {
    const userDataDir = path.join(tmpRoot, 'userData');
    await fs.mkdir(userDataDir, { recursive: true });
    const localPractice = new LocalPracticeStore(userDataDir);

    const makeRecord = (id: string) => ({
      schemaVersion: 1 as const,
      id,
      revision: 1,
      deleted: false,
      groupId: 'grp-1',
      deviceId: 'device-a',
      source: 'timer' as const,
      activity: { type: 'exercise' as const, name: 'Warmup' },
      startedAt: '2026-12-23T10:00:00.000Z',
      localDate: '2026-12-23',
      activeSeconds: 120,
      tempoSegments: [{ bpm: 90, seconds: 120 }],
      bestTempos: { perfect: null, clean: 90, sloppy: null },
      comment: '',
      updatedAt: '2026-12-23T10:02:00.000Z',
    });

    const queuePath = path.join(userDataDir, 'pending-practice.json');
    await fs.writeFile(
      queuePath,
      JSON.stringify({
        schemaVersion: 1,
        entries: [
          {
            libraryPath: libraryDir,
            record: makeRecord('valid-1'),
            queuedAt: '2026-12-23T10:02:00.000Z',
          },
          {
            libraryPath: libraryDir,
            record: { id: 'bad-entry-missing-fields' },
            queuedAt: 'not-a-date',
          },
          {
            libraryPath: libraryDir,
            record: makeRecord('valid-2'),
            queuedAt: '2026-12-23T10:03:00.000Z',
          },
        ],
      }),
      'utf8'
    );

    const loaded = await localPractice.loadPendingEntries();
    expect(loaded.map((e) => e.record.id)).toEqual(['valid-1', 'valid-2']);

    // Original file with the bad entry must have been backed up
    const files = await fs.readdir(userDataDir);
    expect(files.some((f) => f.startsWith('pending-practice.corrupt-'))).toBe(true);

    // Completely unparseable queue file is renamed aside instead of overwritten
    await fs.writeFile(queuePath, '{ broken json', 'utf8');
    const afterCorrupt = await localPractice.loadPendingEntries();
    expect(afterCorrupt).toEqual([]);
    const filesAfterCorrupt = await fs.readdir(userDataDir);
    const corruptCopies = filesAfterCorrupt.filter((f) => f.startsWith('pending-practice.corrupt-'));
    expect(corruptCopies.length).toBeGreaterThanOrEqual(2);
    await expect(fs.access(queuePath)).rejects.toThrow();
  });

  it('keeps recovery snapshots isolated per library', async () => {
    const userDataDir = path.join(tmpRoot, 'userData-recovery');
    await fs.mkdir(userDataDir, { recursive: true });
    const localPractice = new LocalPracticeStore(userDataDir);

    const libA = path.join(tmpRoot, 'LibA');
    const libB = path.join(tmpRoot, 'LibB');

    await localPractice.saveRecovery({
      schemaVersion: 1,
      libraryPath: libA,
      savedAt: '2026-12-23T10:00:00.000Z',
      groupId: 'grp-a',
      completedDrafts: [],
      currentDraft: {
        id: 'draft-a',
        groupId: 'grp-a',
        activity: { type: 'song', songId: 'song-from-a', sectionId: null },
        startedAt: '2026-12-23T09:55:00.000Z',
        localDate: '2026-12-23',
        activeMs: 10000,
        tempoMsByBpm: {},
        tempoOrder: [],
      },
    });

    await localPractice.saveRecovery({
      schemaVersion: 1,
      libraryPath: libB,
      savedAt: '2026-12-23T11:00:00.000Z',
      groupId: 'grp-b',
      completedDrafts: [],
      currentDraft: {
        id: 'draft-b',
        groupId: 'grp-b',
        activity: { type: 'exercise', name: 'LibB Exercise' },
        startedAt: '2026-12-23T10:55:00.000Z',
        localDate: '2026-12-23',
        activeMs: 5000,
        tempoMsByBpm: {},
        tempoOrder: [],
      },
    });

    // Clearing Library B must not affect Library A's recovery snapshot
    await localPractice.clearRecovery({ libraryId: 'lib-b', libraryPath: libB });
    expect(await localPractice.loadRecovery({ libraryId: 'lib-b', libraryPath: libB })).toBeNull();
    const loadedA = await localPractice.loadRecovery({ libraryId: 'lib-a', libraryPath: libA });
    expect(loadedA?.groupId).toBe('grp-a');
    expect(loadedA?.currentDraft?.id).toBe('draft-a');
  });

  it('reports and retries incomplete backups when a song or session log file is unreadable', async () => {
    const pdf = path.join(fixturesDir, 'BackupSong.pdf');
    await createSamplePdf(pdf, 3, 'backup-song');

    const store = new LibraryStore('device-a');
    await store.open(libraryDir, {
      disableAutoRefresh: true,
      now: new Date('2026-12-22T08:00:00Z'),
    });
    const imported = await store.importPdf(pdf);
    if (imported.status !== 'imported') throw new Error('expected imported');

    const song1 = await store.createSong({
      title: 'Healthy Song',
      artist: 'Artist',
      attachments: [{ id: 'a1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 3 }],
      capo: 0,
      sections: [],
      notes: '',
    });
    const song2 = await store.createSong({
      title: 'Unreadable Song',
      artist: 'Artist',
      attachments: [{ id: 'a2', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 3 }],
      capo: 0,
      sections: [],
      notes: '',
    });

    const records = store.buildNewPracticeRecords([
      {
        source: 'manual',
        activity: { type: 'song', songId: song1.id, sectionId: null },
        startedAt: '2026-12-23T09:00:00.000Z',
        localDate: '2026-12-23',
        activeSeconds: 300,
        tempoSegments: [],
        bestTempos: { perfect: null, clean: 100, sloppy: null },
        comment: 'Dec log',
      },
      {
        source: 'manual',
        activity: { type: 'song', songId: song1.id, sectionId: null },
        startedAt: '2026-11-15T09:00:00.000Z',
        localDate: '2026-11-15',
        activeSeconds: 200,
        tempoSegments: [],
        bestTempos: { perfect: null, clean: 90, sloppy: null },
        comment: 'Nov log',
      },
    ]);
    await store.appendPracticeRecords(records);
    await store.close();

    const unreadableSongPath = path.join(libraryDir, 'songs', `${song2.id}.json`);
    const unreadableLogPath = path.join(libraryDir, 'sessions', 'device-a', '2026-12.jsonl');
    await makeFileUnreadable(unreadableSongPath);
    await makeFileUnreadable(unreadableLogPath);

    try {
      const backupDay = new Date(2026, 11, 24, 9, 0, 0);
      const report1 = await runDailyBackupWithReport(libraryDir, backupDay);
      expect(report1.status).toBe('incomplete');
      expect(report1.issues.map((i) => i.relativePath).sort()).toEqual([
        'sessions/device-a/2026-12.jsonl',
        `songs/${song2.id}.json`,
      ]);

      // Healthy song and healthy session log were STILL backed up
      const dayDir = path.join(libraryDir, 'backups', '2026-12-24');
      await fs.access(path.join(dayDir, 'songs', `${song1.id}.json`));
      await fs.access(path.join(dayDir, 'sessions', 'device-a', '2026-11.jsonl'));
      const marker1 = JSON.parse(
        await fs.readFile(path.join(dayDir, BACKUP_MARKER_FILENAME), 'utf8')
      );
      expect(marker1.complete).toBe(false);

      // Restore permissions and retry on the same day -> incomplete backup is retried and completes!
      await restoreFileAccess(unreadableSongPath);
      await restoreFileAccess(unreadableLogPath);

      const report2 = await runDailyBackupWithReport(libraryDir, new Date(2026, 11, 24, 12, 0, 0));
      expect(report2.status).toBe('created');
      expect(report2.issues).toEqual([]);
      await fs.access(path.join(dayDir, 'songs', `${song2.id}.json`));
      await fs.access(path.join(dayDir, 'sessions', 'device-a', '2026-12.jsonl'));

      // Subsequent run on same day is now a no-op
      const report3 = await runDailyBackupWithReport(libraryDir, new Date(2026, 11, 24, 15, 0, 0));
      expect(report3.status).toBe('already_exists');
    } finally {
      await restoreFileAccess(unreadableSongPath).catch(() => {});
      await restoreFileAccess(unreadableLogPath).catch(() => {});
    }
  });

  it('refuses to create a missing library when createIfMissing is false', async () => {
    const missingDir = path.join(tmpRoot, 'UnmountedDrive', 'GuitarLibrary');
    const store = new LibraryStore('device-a');

    const res = await store.open(missingDir, {
      createIfMissing: false,
      disableAutoRefresh: true,
    });
    expect(res.status).toBe('not_found');

    // No folder or files may have been created
    await expect(fs.access(path.join(tmpRoot, 'UnmountedDrive'))).rejects.toThrow();

    // Existing empty folder without library.json also returns not_found when createIfMissing is false
    const emptyFolder = path.join(tmpRoot, 'EmptyExistingFolder');
    await fs.mkdir(emptyFolder, { recursive: true });
    const res2 = await store.open(emptyFolder, {
      createIfMissing: false,
      disableAutoRefresh: true,
    });
    expect(res2.status).toBe('not_found');
    expect(await fs.readdir(emptyFolder)).toEqual([]);
  });

  it('prevents a waking computer from overwriting changes made by another computer after lock expiry', async () => {
    const t0 = new Date('2026-12-23T10:00:00Z');
    const t5m = new Date('2026-12-23T10:05:00Z');
    const t6m = new Date('2026-12-23T10:06:00Z');

    // Computer A opens the library, then goes to sleep
    const computerA = new LibraryStore('device-a');
    let notifiedA: string | null = null;
    computerA.setStateChangeListener((next) => {
      notifiedA = next.readOnlyReason;
    });
    const openA = await computerA.open(libraryDir, {
      now: t0,
      disableAutoRefresh: true,
      hostInfo: { hostname: 'Laptop-A', platform: 'darwin' },
    });
    expect(openA.status).toBe('opened');

    // 5 minutes later (A's lock expired): Computer B opens, saves a tuning, and closes cleanly
    const computerB = new LibraryStore('device-b');
    const openB = await computerB.open(libraryDir, {
      now: t5m,
      disableAutoRefresh: true,
      hostInfo: { hostname: 'Desktop-B', platform: 'win32' },
    });
    expect(openB.status).toBe('opened');
    await computerB.saveCustomTuning({
      name: 'B Tuning DADGAD',
      notes: ['D', 'A', 'D', 'G', 'A', 'D'],
      writtenShift: 0,
    });
    await computerB.close();
    // B closed cleanly, so lock.json is now gone
    await expect(fs.access(path.join(libraryDir, 'lock.json'))).rejects.toThrow();

    // Computer A wakes up: even before a 30s tick, saving must verify the exact lock and refuse!
    await expect(
      computerA.saveCustomTuning({
        name: 'Stale A Tuning',
        notes: ['D', 'A', 'D', 'G', 'B', 'E'],
        writtenShift: 0,
      })
    ).rejects.toThrow(/reopen/i);
    expect(computerA.getState()?.readOnlyReason).toMatch(/reopen/i);
    expect(notifiedA).toMatch(/reopen/i);

    // B's tuning must still be intact on disk
    const settingsOnDisk = JSON.parse(
      await fs.readFile(path.join(libraryDir, 'settings.json'), 'utf8')
    );
    expect(settingsOnDisk.customTunings.map((t: { name: string }) => t.name)).toEqual([
      'B Tuning DADGAD',
    ]);

    // Also verify refreshLockOnce on wake catches missing/changed lock even before any save
    const computerA2 = new LibraryStore('device-a');
    await computerA2.open(libraryDir, { now: t6m, disableAutoRefresh: true });
    await fs.unlink(path.join(libraryDir, 'lock.json'));
    const wakeCheck = await computerA2.refreshLockOnce(new Date('2026-12-23T10:07:00Z'));
    expect(wakeCheck).toBe('lost');
    expect(computerA2.getState()?.readOnlyReason).toMatch(/reopen/i);
    // Must not have recreated lock.json
    await expect(fs.access(path.join(libraryDir, 'lock.json'))).rejects.toThrow();

    await computerA.close();
    await computerA2.close();
  });

  it('ignores a late lock refresh result for a previous library after switching to another library', async () => {
    const libA = path.join(tmpRoot, 'LateCheckLibA');
    const libB = path.join(tmpRoot, 'LateCheckLibB');

    const store = new LibraryStore('device-a');
    await store.open(libA, { disableAutoRefresh: true });

    // Remove libA's lock so the in-flight refresh will observe lock loss
    await fs.unlink(path.join(libA, 'lock.json'));

    // Start refresh for libA and immediately switch to libB without awaiting refresh first
    const lateRefreshPromise = store.refreshLockOnce();
    const openB = await store.open(libB, { disableAutoRefresh: true });
    expect(openB.status).toBe('opened');

    const lateResult = await lateRefreshPromise;
    expect(lateResult).toBe('skipped');

    // Library B must still be open and writable (not marked read-only by libA's late check)
    expect(store.getState()?.libraryPath).toBe(path.resolve(libB));
    expect(store.getState()?.readOnlyReason).toBeNull();
    const saved = await store.saveCustomTuning({
      name: 'LibB Tuning',
      notes: ['D', 'A', 'D', 'G', 'B', 'E'],
      writtenShift: 0,
    });
    expect(saved.map((t) => t.name)).toEqual(['LibB Tuning']);
    await store.close();
  });

  it('does not replace an incomplete backup with a worse retry that drops already-backed-up files', async () => {
    const pdf = path.join(fixturesDir, 'ThreeSongs.pdf');
    await createSamplePdf(pdf, 3, 'three-songs');

    const store = new LibraryStore('device-a');
    await store.open(libraryDir, {
      disableAutoRefresh: true,
      now: new Date(2026, 11, 22, 8, 0, 0),
    });
    const imported = await store.importPdf(pdf);
    if (imported.status !== 'imported') throw new Error('expected imported');

    const s1 = await store.createSong({
      title: 'Song 1',
      artist: 'A',
      attachments: [{ id: 'a1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 3 }],
      capo: 0,
      sections: [],
      notes: '',
    });
    const s2 = await store.createSong({
      title: 'Song 2',
      artist: 'A',
      attachments: [{ id: 'a2', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 3 }],
      capo: 0,
      sections: [],
      notes: '',
    });
    const s3 = await store.createSong({
      title: 'Song 3',
      artist: 'A',
      attachments: [{ id: 'a3', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 3 }],
      capo: 0,
      sections: [],
      notes: '',
    });
    await store.close();

    const s2Path = path.join(libraryDir, 'songs', `${s2.id}.json`);
    const s3Path = path.join(libraryDir, 'songs', `${s3.id}.json`);
    const dayDir = path.join(libraryDir, 'backups', '2026-12-24');

    try {
      // First attempt: only s3 is unreadable -> backs up s1 and s2
      await makeFileUnreadable(s3Path);
      const first = await runDailyBackupWithReport(libraryDir, new Date(2026, 11, 24, 9, 0, 0));
      expect(first.status).toBe('incomplete');
      await fs.access(path.join(dayDir, 'songs', `${s1.id}.json`));
      await fs.access(path.join(dayDir, 'songs', `${s2.id}.json`));

      // Second attempt (worse): both s2 and s3 are unreadable -> must NOT drop s2 from today's backup!
      await makeFileUnreadable(s2Path);
      const second = await runDailyBackupWithReport(libraryDir, new Date(2026, 11, 24, 10, 0, 0));
      expect(second.status).toBe('incomplete');
      await fs.access(path.join(dayDir, 'songs', `${s1.id}.json`));
      await fs.access(path.join(dayDir, 'songs', `${s2.id}.json`));

      // Third attempt: all readable -> replaces and completes with all 3 songs
      await restoreFileAccess(s2Path);
      await restoreFileAccess(s3Path);
      const third = await runDailyBackupWithReport(libraryDir, new Date(2026, 11, 24, 11, 0, 0));
      expect(third.status).toBe('created');
      await fs.access(path.join(dayDir, 'songs', `${s1.id}.json`));
      await fs.access(path.join(dayDir, 'songs', `${s2.id}.json`));
      await fs.access(path.join(dayDir, 'songs', `${s3.id}.json`));
    } finally {
      await restoreFileAccess(s2Path).catch(() => {});
      await restoreFileAccess(s3Path).catch(() => {});
    }
  });

  it('keeps main-process read-only mode enforced when retryLoadSettings finds a newer schema version', async () => {
    const pdf = path.join(fixturesDir, 'NewerSettings.pdf');
    await createSamplePdf(pdf, 2, 'newer-settings');

    const store = new LibraryStore('device-a');
    await store.open(libraryDir, { disableAutoRefresh: true });
    const imported = await store.importPdf(pdf);
    if (imported.status !== 'imported') throw new Error('expected imported');
    await store.close();

    const settingsPath = path.join(libraryDir, 'settings.json');
    await fs.writeFile(settingsPath, '{ invalid json', 'utf8');
    const opened = await store.open(libraryDir, { disableAutoRefresh: true });
    expect(opened.status).toBe('opened');
    if (opened.status !== 'opened') throw new Error('expected opened');
    expect(opened.state.settingsError).toBeTruthy();
    expect(opened.state.readOnlyReason).toBeNull();

    // Replace settings.json with a newer schema version, then retry
    await fs.writeFile(
      settingsPath,
      JSON.stringify({
        schemaVersion: 99,
        customTunings: [],
        metronomePresets: [],
        updatedAt: '2026-12-23T12:00:00.000Z',
      }),
      'utf8'
    );

    await expect(store.retryLoadSettings()).rejects.toThrow(/newer schema version/i);

    // Main process state MUST remain read-only and reject song writes
    expect(store.getState()?.readOnlyReason).toMatch(/newer schema version/i);
    await expect(
      store.createSong({
        title: 'Should Be Blocked',
        artist: 'Nobody',
        attachments: [{ id: 'a1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 2 }],
        capo: 0,
        sections: [],
        notes: '',
      })
    ).rejects.toThrow(/newer schema version/i);
    await store.close();
  });

  it('coalesces overlapping lock refreshes and allows saves during a refresh without false read-only', async () => {
    const t0 = new Date('2026-12-23T10:00:00Z');
    const t1 = new Date('2026-12-23T10:00:30Z');
    const t2 = new Date('2026-12-23T10:00:31Z');
    const t3 = new Date('2026-12-23T10:01:00Z');

    const store = new LibraryStore('device-a');
    const opened = await store.open(libraryDir, { now: t0, disableAutoRefresh: true });
    expect(opened.status).toBe('opened');

    // 1. Two refreshes triggered at once (e.g. wake check + 30-second interval)
    const [r1, r2] = await Promise.all([
      store.refreshLockOnce(t1),
      store.refreshLockOnce(t2),
    ]);
    expect(r1).toBe('refreshed');
    expect(r2).toBe('refreshed');
    expect(store.getState()?.readOnlyReason).toBeNull();

    // 2. Saving concurrently while a lock refresh is in flight
    const [refreshRes, savedTunings] = await Promise.all([
      store.refreshLockOnce(t3),
      store.saveCustomTuning({
        name: 'Concurrent Tuning',
        notes: ['D', 'A', 'D', 'G', 'B', 'E'],
        writtenShift: 0,
      }),
    ]);
    expect(refreshRes).toBe('refreshed');
    expect(savedTunings.map((t) => t.name)).toEqual(['Concurrent Tuning']);
    expect(store.getState()?.readOnlyReason).toBeNull();

    // 3. Even if lock.json on disk has a newer refreshedAt from an earlier write whose response errored,
    //    matching deviceId + acquiredAt still allows saving and refreshing
    const lockPath = path.join(libraryDir, 'lock.json');
    const onDisk = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    await fs.writeFile(
      lockPath,
      JSON.stringify({ ...onDisk, refreshedAt: '2026-12-23T10:01:15.000Z' }),
      'utf8'
    );
    const savedAgain = await store.saveCustomTuning({
      name: 'After Unacknowledged Refresh',
      notes: ['D', 'A', 'D', 'G', 'A', 'D'],
      writtenShift: 0,
    });
    expect(savedAgain.map((t) => t.name)).toEqual([
      'Concurrent Tuning',
      'After Unacknowledged Refresh',
    ]);
    expect(await store.refreshLockOnce(new Date('2026-12-23T10:01:30Z'))).toBe('refreshed');
    expect(store.getState()?.readOnlyReason).toBeNull();

    await store.close();
  });

  it('keeps every change when song edits, archiving and tuning deletion overlap', async () => {
    const store = new LibraryStore('device-a');
    await store.open(libraryDir, { disableAutoRefresh: true });
    const pdfPath = path.join(fixturesDir, 'overlap.pdf');
    await createSamplePdf(pdfPath, 1);
    const imported = await store.importPdf(pdfPath);
    if (imported.status !== 'imported') throw new Error('expected imported');
    const [tuning] = await store.saveCustomTuning({
      name: 'Open C',
      notes: ['C', 'G', 'C', 'G', 'C', 'E'],
      writtenShift: 0,
    });
    const song = await store.createSong({
      title: 'Overlap Song',
      artist: 'Tester',
      attachments: [
        { id: 'a1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 1 },
      ],
      capo: 0,
      sections: [],
      notes: '',
    });

    const [, , deletion] = await Promise.allSettled([
      store.updateSong({
        id: song.id,
        title: song.title,
        artist: song.artist,
        attachments: song.attachments,
        tuningId: tuning!.id,
        capo: 2,
        sections: [],
        notes: '',
      }),
      store.setSongArchived(song.id, true),
      store.deleteCustomTuning(tuning!.id),
    ]);

    expect(deletion.status).toBe('rejected');
    const expected = { tuningId: tuning!.id, capo: 2, archived: true };
    expect(store.getState()?.songs[0]).toMatchObject(expected);
    const onDisk = JSON.parse(
      await fs.readFile(path.join(libraryDir, 'songs', `${song.id}.json`), 'utf8')
    );
    expect(onDisk).toMatchObject(expected);

    // A rejected change must not block later ones
    expect((await store.setSongArchived(song.id, false)).archived).toBe(false);

    await store.close();
  });

  it('handles missing, invalid-format, newer-version, and symlinked settings.json on open', async () => {
    const store = new LibraryStore('device-a');
    await store.open(libraryDir, { disableAutoRefresh: true });
    await store.close();

    const settingsPath = path.join(libraryDir, 'settings.json');

    // 1. Missing settings.json is recreated with defaults
    await fs.rm(settingsPath);
    const missingOpen = await store.open(libraryDir, { disableAutoRefresh: true });
    expect(missingOpen.status).toBe('opened');
    if (missingOpen.status !== 'opened') throw new Error('expected opened');
    expect(missingOpen.state.settingsError).toBeNull();
    expect(missingOpen.state.damagedFiles.map((d) => d.relativePath)).not.toContain('settings.json');
    await fs.access(settingsPath);
    await store.close();

    // 2. Wrong format (valid JSON, fails SettingsSchema) falls back to defaults with a warning
    await fs.writeFile(
      settingsPath,
      JSON.stringify({ schemaVersion: 1, customTunings: 'not-an-array' }),
      'utf8'
    );
    const invalidOpen = await store.open(libraryDir, { disableAutoRefresh: true });
    expect(invalidOpen.status).toBe('opened');
    if (invalidOpen.status !== 'opened') throw new Error('expected opened');
    expect(invalidOpen.state.settingsError).toBe('Invalid settings format');
    expect(invalidOpen.state.damagedFiles).toContainEqual({
      relativePath: 'settings.json',
      reason: 'Invalid settings format',
    });
    await store.close();

    // 3. Newer schema version opens in read-only mode
    await fs.writeFile(
      settingsPath,
      JSON.stringify({
        schemaVersion: 99,
        customTunings: [],
        metronomePresets: [],
        updatedAt: '2026-12-23T12:00:00.000Z',
      }),
      'utf8'
    );
    const newerOpen = await store.open(libraryDir, { disableAutoRefresh: true });
    expect(newerOpen.status).toBe('opened');
    if (newerOpen.status !== 'opened') throw new Error('expected opened');
    expect(newerOpen.state.settingsError).toBeNull();
    expect(newerOpen.state.readOnlyReason).toMatch(/newer schema version \(v99\)/i);
    await store.close();

    // 4. Symbolic link is rejected with a warning and falls back to defaults
    const outsideDir = path.join(tmpRoot, 'outside');
    const outsideFile = path.join(outsideDir, 'external-settings.json');
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(outsideFile, '{}', 'utf8');
    await fs.rm(settingsPath);
    if (canSymlinkFiles) {
      await fs.symlink(outsideFile, settingsPath);
    } else {
      await symlinkFolder(outsideDir, settingsPath);
    }
    const symlinkOpen = await store.open(libraryDir, { disableAutoRefresh: true });
    expect(symlinkOpen.status).toBe('opened');
    if (symlinkOpen.status !== 'opened') throw new Error('expected opened');
    expect(symlinkOpen.state.settingsError).toBe('Symlink is not allowed inside the library');
    expect(symlinkOpen.state.damagedFiles).toContainEqual({
      relativePath: 'settings.json',
      reason: 'Symlink is not allowed inside the library',
    });
    await store.close();
  });

  it('handles missing, damaged, invalid-format, symlinked, and read-only cases in retryLoadSettings', async () => {
    const store = new LibraryStore('device-a');
    await store.open(libraryDir, { disableAutoRefresh: true });
    await store.saveCustomTuning({
      name: 'Drop C',
      notes: ['C', 'G', 'C', 'F', 'A', 'D'],
      writtenShift: 0,
    });
    await store.close();

    const settingsPath = path.join(libraryDir, 'settings.json');
    const validContent = await fs.readFile(settingsPath, 'utf8');

    // Open with corrupt settings.json so settingsError is set
    await fs.writeFile(settingsPath, '{ broken json', 'utf8');
    const opened = await store.open(libraryDir, { disableAutoRefresh: true });
    expect(opened.status).toBe('opened');
    if (opened.status !== 'opened') throw new Error('expected opened');
    expect(opened.state.settingsError).toBeTruthy();

    // 1. Damaged JSON on retry rejects and preserves settingsError
    await expect(store.retryLoadSettings()).rejects.toThrow(/Could not load settings\.json:/);
    expect(store.getState()?.settingsError).toBeTruthy();

    // 2. Wrong format on retry rejects with Invalid settings format
    await fs.writeFile(
      settingsPath,
      JSON.stringify({ schemaVersion: 1, metronomePresets: 'bad' }),
      'utf8'
    );
    await expect(store.retryLoadSettings()).rejects.toThrow(
      /^Could not load settings\.json: Invalid settings format$/
    );
    expect(store.getState()?.settingsError).toBe('Invalid settings format');

    // 3. Symbolic link on retry rejects and sets symlink settingsError
    const outsideDir = path.join(tmpRoot, 'outside-retry');
    const outsideFile = path.join(outsideDir, 'external-settings.json');
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(outsideFile, validContent, 'utf8');
    await fs.rm(settingsPath);
    if (canSymlinkFiles) {
      await fs.symlink(outsideFile, settingsPath);
    } else {
      await symlinkFolder(outsideDir, settingsPath);
    }
    await expect(store.retryLoadSettings()).rejects.toThrow(
      'Could not load settings.json: Symlink is not allowed inside the library'
    );
    expect(store.getState()?.settingsError).toBe('Symlink is not allowed inside the library');

    // 4. Missing settings.json on retry while writable recreates defaults and clears error
    await fs.rm(settingsPath, { recursive: true, force: true });
    const recreated = await store.retryLoadSettings();
    expect(recreated.settingsError).toBeNull();
    expect(recreated.settings.customTunings).toEqual([]);
    expect(recreated.damagedFiles.map((d) => d.relativePath)).not.toContain('settings.json');
    await fs.access(settingsPath);

    // 5. Retry while read-only (after lock takeover):
    //    - loads valid settings without requiring a write lock
    //    - returns defaults when settings.json is missing without writing to disk
    const deviceB = new LibraryStore('device-b');
    const takeover = await deviceB.open(libraryDir, { force: true, disableAutoRefresh: true });
    expect(takeover.status).toBe('opened');
    expect(await store.refreshLockOnce()).toBe('lost');
    expect(store.getState()?.readOnlyReason).toBeTruthy();

    await fs.writeFile(settingsPath, validContent, 'utf8');
    const retriedValidReadOnly = await store.retryLoadSettings();
    expect(retriedValidReadOnly.settingsError).toBeNull();
    expect(retriedValidReadOnly.readOnlyReason).toBeTruthy();
    expect(retriedValidReadOnly.settings.customTunings.map((t) => t.name)).toEqual(['Drop C']);

    await fs.rm(settingsPath);
    const retriedMissingReadOnly = await store.retryLoadSettings();
    expect(retriedMissingReadOnly.settingsError).toBeNull();
    expect(retriedMissingReadOnly.readOnlyReason).toBeTruthy();
    expect(retriedMissingReadOnly.settings.customTunings).toEqual([]);
    await expect(fs.access(settingsPath)).rejects.toThrow();

    await deviceB.close();
    await store.close();
  });
});
