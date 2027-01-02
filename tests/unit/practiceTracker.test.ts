import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractDraftsFromRecovery,
  formatDisplayDate,
  formatDuration,
  formatPracticeActivityName,
  formatReadableDuration,
  getHighestTempoUsed,
  mergePracticeRecords,
  parseDurationInput,
  PracticeTimerEngine,
} from '../../src/core/practiceTracker';
import {
  BACKUP_MARKER_FILENAME,
  runDailyBackupWithReport,
} from '../../src/main/storage/dailyBackup';
import { LibraryStore } from '../../src/main/storage/libraryStore';
import { LocalPracticeStore } from '../../src/main/storage/localPracticeStore';

describe('PracticeTimerEngine core logic', () => {
  it('records 90 BPM then 100 BPM segments within 1 second and excludes non-metronome time from segments', () => {
    let seq = 0;
    const engine = new PracticeTimerEngine(() => `id-${++seq}`);
    const t0 = Date.parse('2026-12-23T10:00:00Z');

    // Start at 90 BPM for 40 seconds
    engine.start({ type: 'song', songId: 'song-1', sectionId: null }, t0, 90);
    engine.tick(t0 + 40_000);

    // Switch to 100 BPM for 25 seconds
    engine.setMetronomeState(true, 100, t0 + 40_000);
    engine.tick(t0 + 65_000);

    // Turn metronome off for 10 seconds (still active time, no tempo segment)
    engine.setMetronomeState(false, 100, t0 + 65_000);
    const finalized = engine.stop(t0 + 75_000);

    expect(finalized).toHaveLength(1);
    const rec = finalized[0]!;
    expect(rec.activeSeconds).toBe(75);
    expect(rec.tempoSegments).toEqual([
      { bpm: 90, seconds: 40 },
      { bpm: 100, seconds: 25 },
    ]);
    expect(getHighestTempoUsed(rec.tempoSegments)).toBe(100);
  });

  it('creates two records in the same group when switching sections mid-session', () => {
    let seq = 0;
    const engine = new PracticeTimerEngine(() => `id-${++seq}`);
    const t0 = Date.parse('2026-12-23T11:00:00Z');

    engine.start({ type: 'song', songId: 'song-1', sectionId: null }, t0, 90);
    engine.tick(t0 + 30_000);

    // Switch to Solo section at t0 + 30s
    engine.switchActivity({ type: 'song', songId: 'song-1', sectionId: 'sec-solo' }, t0 + 30_000);
    engine.setMetronomeState(true, 100, t0 + 30_000);
    const drafts = engine.stop(t0 + 50_000);

    expect(drafts).toHaveLength(2);
    expect(drafts[0]!.groupId).toBe(drafts[1]!.groupId);
    expect(drafts[0]!.activity).toEqual({ type: 'song', songId: 'song-1', sectionId: null });
    expect(drafts[0]!.activeSeconds).toBe(30);
    expect(drafts[0]!.tempoSegments).toEqual([{ bpm: 90, seconds: 30 }]);

    expect(drafts[1]!.activity).toEqual({ type: 'song', songId: 'song-1', sectionId: 'sec-solo' });
    expect(drafts[1]!.activeSeconds).toBe(20);
    expect(drafts[1]!.tempoSegments).toEqual([{ bpm: 100, seconds: 20 }]);
  });

  it('excludes sleep duration when pauseForSleep is triggered', () => {
    const engine = new PracticeTimerEngine();
    const t0 = Date.parse('2026-12-23T12:00:00Z');

    engine.start({ type: 'exercise', name: 'Alternate picking' }, t0, 120);
    engine.tick(t0 + 15_000);

    // Computer sleeps at t0 + 20s for 2 hours (7200s)
    engine.pauseForSleep(t0 + 20_000);
    expect(engine.getStatus()).toBe('paused');

    // Resume 2 hours later for 10 more seconds
    const tResume = t0 + 20_000 + 7_200_000;
    engine.start({ type: 'exercise', name: 'Alternate picking' }, tResume, 120);
    const finalized = engine.stop(tResume + 10_000);

    expect(finalized).toHaveLength(1);
    expect(finalized[0]!.activeSeconds).toBe(30);
    expect(finalized[0]!.tempoSegments).toEqual([{ bpm: 120, seconds: 30 }]);
  });

  it('exports and restores crash recovery snapshots cleanly', () => {
    const engine = new PracticeTimerEngine();
    const t0 = Date.parse('2026-12-23T13:00:00Z');

    engine.start({ type: 'song', songId: 'song-a', sectionId: null }, t0, 88);
    const snap = engine.exportRecoverySnapshot({ libraryId: 'lib-1', libraryPath: '/fake/lib' }, t0 + 18_000);
    expect(snap).not.toBeNull();

    const recovered = extractDraftsFromRecovery(snap!);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]!.activeSeconds).toBe(18);
    expect(recovered[0]!.tempoSegments).toEqual([{ bpm: 88, seconds: 18 }]);
  });

  it('formats and parses duration inputs cleanly', () => {
    expect(formatDuration(90)).toBe('01:30');
    expect(formatDuration(3665)).toBe('1:01:05');
    expect(parseDurationInput('05:30')).toBe(330);
    expect(parseDurationInput('1:02:03')).toBe(3723);
    expect(parseDurationInput('45')).toBe(45);
    expect(parseDurationInput('bad')).toBeNull();
  });
});

describe('Practice log cross-device edits, retry queue, truncated lines, and daily backups', () => {
  it('merges cross-device edits (device B edits device A record) and handles deletion', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-practice-cross-'));
    try {
      // Device A creates a record
      const storeA = new LibraryStore('device-a');
      const openA = await storeA.open(tmpDir, { disableAutoRefresh: true });
      expect(openA.status).toBe('opened');

      const created = storeA.buildNewPracticeRecords([
        {
          source: 'timer',
          activity: { type: 'song', songId: 'song-1', sectionId: 'sec-solo' },
          startedAt: '2026-12-23T09:00:00Z',
          localDate: '2026-12-23',
          activeSeconds: 600,
          tempoSegments: [{ bpm: 100, seconds: 600 }],
          bestTempos: { perfect: null, clean: null, sloppy: 100 },
          comment: 'First pass',
        },
      ]);
      await storeA.appendPracticeRecords(created);
      await storeA.close();

      // Device B opens library, edits the record (clears sloppy, sets clean 100), saves to device-b folder
      const storeB = new LibraryStore('device-b');
      const openB = await storeB.open(tmpDir, { disableAutoRefresh: true });
      expect(openB.status).toBe('opened');
      if (openB.status === 'opened') {
        expect(openB.state.practiceRecords).toHaveLength(1);
        expect(openB.state.practiceRecords[0]?.bestTempos.sloppy).toBe(100);
      }

      const recId = created[0]!.id;
      const updatedRec = storeB.buildUpdatedPracticeRecord({
        id: recId,
        groupId: created[0]!.groupId,
        source: 'timer',
        activity: { type: 'song', songId: 'song-1', sectionId: 'sec-solo' },
        startedAt: '2026-12-23T09:00:00Z',
        localDate: '2026-12-23',
        activeSeconds: 600,
        tempoSegments: [{ bpm: 100, seconds: 600 }],
        bestTempos: { perfect: null, clean: 100, sloppy: null },
        comment: 'Cleaned up on PC B',
      });
      expect(updatedRec.revision).toBe(2);
      await storeB.appendPracticeRecords([updatedRec]);
      await storeB.close();

      // Confirm each device wrote only to its own folder
      await fs.access(path.join(tmpDir, 'sessions', 'device-a', '2026-12.jsonl'));
      await fs.access(path.join(tmpDir, 'sessions', 'device-b', '2026-12.jsonl'));

      // Device A reopens and sees Device B's edited revision with no duplicate
      const storeA2 = new LibraryStore('device-a');
      const openA2 = await storeA2.open(tmpDir, { disableAutoRefresh: true });
      expect(openA2.status).toBe('opened');
      if (openA2.status === 'opened') {
        expect(openA2.state.practiceRecords).toHaveLength(1);
        expect(openA2.state.practiceRecords[0]?.revision).toBe(2);
        expect(openA2.state.practiceRecords[0]?.bestTempos).toEqual({
          perfect: null,
          clean: 100,
          sloppy: null,
        });
        expect(openA2.state.practiceRecords[0]?.comment).toBe('Cleaned up on PC B');
      }

      // Delete record on Device A and confirm it disappears after merge
      const deletedRec = storeA2.buildDeletedPracticeRecord(recId);
      await storeA2.appendPracticeRecords([deletedRec]);
      expect(storeA2.getState()?.practiceRecords).toHaveLength(0);
      await storeA2.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('queues records locally when library disconnects and writes exactly once after reconnection', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-practice-disconnect-'));
    const libDir = path.join(tmpRoot, 'Library');
    const detachedDir = path.join(tmpRoot, 'Library-detached');
    const userDataDir = path.join(tmpRoot, 'userData');
    await fs.mkdir(userDataDir, { recursive: true });

    try {
      const store = new LibraryStore('device-a');
      const localPractice = new LocalPracticeStore(userDataDir);
      await store.open(libDir, { disableAutoRefresh: true });
      const libraryRef = {
        libraryId: store.getState()!.meta.libraryId,
        libraryPath: libDir,
      };

      const records = store.buildNewPracticeRecords([
        {
          source: 'timer',
          activity: { type: 'exercise', name: 'Spider walk' },
          startedAt: '2026-12-23T14:00:00Z',
          localDate: '2026-12-23',
          activeSeconds: 180,
          tempoSegments: [{ bpm: 95, seconds: 180 }],
          bestTempos: { perfect: 95, clean: null, sloppy: null },
          comment: 'During network drop',
        },
      ]);

      // Simulate drive disconnect by moving library folder away
      await fs.rename(libDir, detachedDir);
      await expect(store.appendPracticeRecords(records)).rejects.toThrow();

      // Hold locally in pending queue
      await localPractice.enqueuePending(libraryRef, records);
      expect((await localPractice.getPendingStatus(libraryRef)).pendingCount).toBe(1);

      // Reconnect drive
      await fs.rename(detachedDir, libDir);

      // Flush twice to verify idempotency (written exactly once!)
      const pending = await localPractice.loadPendingEntries();
      await store.appendPracticeRecords(pending.map((e) => e.record));
      await store.appendPracticeRecords(pending.map((e) => e.record));
      await localPractice.removeReplaced(
        libraryRef,
        pending.map((e) => e.record)
      );
      expect((await localPractice.getPendingStatus(libraryRef)).pendingCount).toBe(0);

      const logPath = path.join(libDir, 'sessions', 'device-a', '2026-12.jsonl');
      const lines = (await fs.readFile(logPath, 'utf8')).trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!).id).toBe(records[0]!.id);
      await store.close();
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('appends cleanly on a new line after a truncated last JSONL line', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-practice-trunc-'));
    try {
      const store = new LibraryStore('device-a');
      await store.open(tmpDir, { disableAutoRefresh: true });

      const logDir = path.join(tmpDir, 'sessions', 'device-a');
      await fs.mkdir(logDir, { recursive: true });
      const logPath = path.join(logDir, '2026-12.jsonl');
      // Write a truncated line with no trailing newline
      await fs.writeFile(logPath, '{"schemaVersion":1,"id":"broken', 'utf8');

      const records = store.buildNewPracticeRecords([
        {
          source: 'manual',
          activity: { type: 'exercise', name: 'Legato' },
          startedAt: '2026-12-23T15:00:00Z',
          localDate: '2026-12-23',
          activeSeconds: 300,
          tempoSegments: [],
          bestTempos: { perfect: null, clean: 110, sloppy: null },
          comment: 'After truncated line',
        },
      ]);
      await store.appendPracticeRecords(records);
      await store.close();

      // Reopen: damaged line reported, valid record loaded
      const store2 = new LibraryStore('device-a');
      const reopened = await store2.open(tmpDir, { disableAutoRefresh: true });
      expect(reopened.status).toBe('opened');
      if (reopened.status === 'opened') {
        expect(reopened.state.practiceRecords).toHaveLength(1);
        expect(reopened.state.practiceRecords[0]?.comment).toBe('After truncated line');
        expect(reopened.state.damagedFiles.some((d) => d.relativePath.includes('2026-12.jsonl:1'))).toBe(
          true
        );
      }
      await store2.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('creates daily backups excluding PDFs/lock and prunes beyond 14 days', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-practice-backup-'));
    try {
      const store = new LibraryStore('device-a');
      const opened = await store.open(tmpDir, {
        disableAutoRefresh: true,
        now: new Date('2026-12-23T08:00:00Z'),
      });
      expect(opened.status).toBe('opened');
      if (opened.status !== 'opened') throw new Error('expected opened');
      const libraryId = opened.state.meta.libraryId;
      await fs.writeFile(path.join(tmpDir, 'pdfs', 'huge.pdf'), 'PDFBYTES', 'utf8');

      // Seed 15 older daily backup directories with matching library markers
      const backupsRoot = path.join(tmpDir, 'backups');
      for (let day = 1; day <= 15; day += 1) {
        const d = `2026-11-${String(day).padStart(2, '0')}`;
        const dirPath = path.join(backupsRoot, d);
        await fs.mkdir(dirPath, { recursive: true });
        await fs.writeFile(
          path.join(dirPath, BACKUP_MARKER_FILENAME),
          JSON.stringify({
            schemaVersion: 1,
            libraryId,
            backupDate: d,
            createdAt: `2026-11-${String(day).padStart(2, '0')}T08:00:00.000Z`,
          }),
          'utf8'
        );
      }

      // Run backup for a new day (2026-12-24)
      const created = await runDailyBackupWithReport(tmpDir, new Date('2026-12-24T08:00:00Z'));
      expect(created.status).toBe('created');
      // Second call on same day is a no-op
      const createdAgain = await runDailyBackupWithReport(tmpDir, new Date('2026-12-24T12:00:00Z'));
      expect(createdAgain.status).toBe('already_exists');

      const dayDirs = (await fs.readdir(backupsRoot))
        .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n))
        .sort();
      expect(dayDirs).toHaveLength(14);
      expect(dayDirs[dayDirs.length - 1]).toBe('2026-12-24');

      // Confirm library.json & settings.json backed up, but pdfs/ and lock.json are NOT
      const todayBackup = path.join(backupsRoot, '2026-12-24');
      await fs.access(path.join(todayBackup, 'library.json'));
      await fs.access(path.join(todayBackup, 'settings.json'));
      await expect(fs.access(path.join(todayBackup, 'pdfs'))).rejects.toThrow();
      await expect(fs.access(path.join(todayBackup, 'lock.json'))).rejects.toThrow();
      await store.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('mergePracticeRecords picks highest revision then latest updatedAt', () => {
    const base = {
      schemaVersion: 1,
      id: 'rec-1',
      revision: 1,
      deleted: false,
      groupId: 'grp-1',
      deviceId: 'dev-a',
      source: 'timer' as const,
      activity: { type: 'exercise' as const, name: 'Scales' },
      startedAt: '2026-12-23T10:00:00Z',
      localDate: '2026-12-23',
      activeSeconds: 300,
      tempoSegments: [],
      bestTempos: { perfect: null, clean: 90, sloppy: null },
      comment: 'v1',
      updatedAt: '2026-12-23T10:05:00Z',
    };
    const merged = mergePracticeRecords([
      base,
      { ...base, revision: 2, comment: 'v2-early', updatedAt: '2026-12-23T10:06:00Z' },
      { ...base, revision: 2, comment: 'v2-late', updatedAt: '2026-12-23T10:07:00Z' },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.comment).toBe('v2-late');
  });
});

describe('Readable date and duration formatters', () => {
  it('formats durations as h m s omitting leading zero units', () => {
    expect(formatReadableDuration(0)).toBe('0s');
    expect(formatReadableDuration(-5)).toBe('0s');
    expect(formatReadableDuration(45)).toBe('45s');
    expect(formatReadableDuration(60)).toBe('1m 0s');
    expect(formatReadableDuration(330)).toBe('5m 30s');
    expect(formatReadableDuration(3605)).toBe('1h 0m 5s');
    expect(formatReadableDuration(9 * 3600 + 40 * 60)).toBe('9h 40m 0s');
  });

  it('formats dates as Today, Yesterday, D Mon, or D Mon YYYY', () => {
    const now = new Date(2026, 11, 24, 15, 30, 0); // 24 Dec 2026 local
    expect(formatDisplayDate('2026-12-24', { now })).toBe('Today');
    expect(formatDisplayDate('2026-12-23', { now })).toBe('Yesterday');
    expect(formatDisplayDate('2026-12-05', { now })).toBe('5 Dec');
    expect(formatDisplayDate('2026-01-01', { now })).toBe('1 Jan');
    expect(formatDisplayDate('2025-12-24', { now })).toBe('24 Dec 2025');
    // Chart axis mode disables Today/Yesterday
    expect(formatDisplayDate('2026-12-24', { now, relative: false })).toBe('24 Dec');
    expect(formatDisplayDate('2026-12-23', { now, relative: false })).toBe('23 Dec');
    expect(formatDisplayDate('2025-12-24', { now, relative: false })).toBe('24 Dec 2025');
    // Month boundary for Yesterday
    const mar1 = new Date(2026, 2, 1, 9, 0, 0);
    expect(formatDisplayDate('2026-02-28', { now: mar1 })).toBe('Yesterday');
  });

  it('does not shift localDate backward in a time zone behind UTC', () => {
    const prevTz = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      const now = new Date(2026, 11, 24, 18, 0, 0);
      expect(now.getTimezoneOffset()).toBeGreaterThan(0);
      // Confirm new Date('2026-12-24') would have shifted to the 23rd in this TZ
      expect(new Date('2026-12-24').getDate()).toBe(23);
      // formatDisplayDate must stay on 24 Dec
      expect(formatDisplayDate('2026-12-24', { now })).toBe('Today');
      expect(formatDisplayDate('2026-12-24', { now, relative: false })).toBe('24 Dec');
      expect(formatDisplayDate('2025-12-24', { now })).toBe('24 Dec 2025');
    } finally {
      if (prevTz === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = prevTz;
      }
    }
  });

  it('formats practice activity names consistently for songs, sections, removed sections, unknown songs, and exercises', () => {
    const songs = [
      {
        schemaVersion: 1,
        id: 'song-1',
        title: 'Autumn Leaves',
        artist: 'Joseph Kosma',
        attachments: [{ id: 'att-1', type: 'pdf' as const, documentId: 'doc-1', startPage: 1, endPage: 2 }],
        capo: 0,
        sections: [{ id: 'sec-solo', name: 'Solo' }],
        notes: '',
        archived: false,
        updatedAt: '2026-12-24T00:00:00.000Z',
      },
    ];

    expect(
      formatPracticeActivityName({ type: 'song', songId: 'song-1', sectionId: null }, songs)
    ).toBe('Autumn Leaves');
    expect(
      formatPracticeActivityName({ type: 'song', songId: 'song-1', sectionId: 'sec-solo' }, songs)
    ).toBe('Autumn Leaves — Solo');
    expect(
      formatPracticeActivityName(
        { type: 'song', songId: 'song-1', sectionId: 'sec-deleted' },
        songs
      )
    ).toBe('Autumn Leaves — Removed section');
    expect(
      formatPracticeActivityName({ type: 'song', songId: 'missing-song', sectionId: null }, songs)
    ).toBe('Unknown song');
    expect(
      formatPracticeActivityName({ type: 'exercise', name: 'Spider Walk' }, songs)
    ).toBe('Spider Walk');
    expect(
      formatPracticeActivityName({ type: 'exercise', name: 'Spider Walk' }, songs, {
        prefixExercise: true,
      })
    ).toBe('Exercise: Spider Walk');
  });
});
