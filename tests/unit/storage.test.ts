import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultMetronomeConfig } from '../../src/core/metronome';
import * as atomicWrite from '../../src/main/storage/atomicWrite';
import { writeJsonAtomic } from '../../src/main/storage/atomicWrite';
import { LibraryStore } from '../../src/main/storage/libraryStore';
import { LocalConfigStore } from '../../src/main/storage/localConfig';

async function createSamplePdf(filePath: string, pageCount: number, marker = 'test'): Promise<void> {
  const doc = await PDFDocument.create();
  doc.setTitle(marker);
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([300, 400]);
    page.drawText(`${marker} - Page ${i + 1}`, { x: 24, y: 360, size: 14 });
  }
  const bytes = await doc.save();
  await fs.writeFile(filePath, bytes);
}

describe('LibraryStore and storage rules', () => {
  let tmpRoot: string;
  let libraryDir: string;
  let fixturesDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'guitar-toolbox-test-'));
    libraryDir = path.join(tmpRoot, 'GuitarLibrary');
    fixturesDir = path.join(tmpRoot, 'fixtures');
    await fs.mkdir(fixturesDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('writes JSON atomically without leaving temporary files and preserves old file on failure', async () => {
    const targetPath = path.join(tmpRoot, 'atomic.json');
    await writeJsonAtomic(targetPath, { value: 'original' });

    const dirEntriesAfterOk = await fs.readdir(tmpRoot);
    expect(dirEntriesAfterOk.filter((f) => f.startsWith('.tmp-'))).toEqual([]);
    expect(JSON.parse(await fs.readFile(targetPath, 'utf8'))).toEqual({ value: 'original' });

    // Trigger serialization failure (BigInt cannot be JSON-stringified)
    await expect(writeJsonAtomic(targetPath, { bad: BigInt(1) })).rejects.toThrow();

    // Original file must remain intact and valid
    expect(JSON.parse(await fs.readFile(targetPath, 'utf8'))).toEqual({ value: 'original' });
    const dirEntriesAfterFail = await fs.readdir(tmpRoot);
    expect(dirEntriesAfterFail.filter((f) => f.startsWith('.tmp-'))).toEqual([]);
  });

  it('creates 3 songs from 1 songbook PDF and syncs cleanly between two devices', async () => {
    const songbookPdf = path.join(fixturesDir, 'Acoustic Songbook.pdf');
    await createSamplePdf(songbookPdf, 20, 'Acoustic Songbook');

    const deviceA = new LibraryStore('device-a');
    const openA = await deviceA.open(libraryDir, { disableAutoRefresh: true });
    expect(openA.status).toBe('opened');

    const imported = await deviceA.importPdf(songbookPdf);
    expect(imported.status).toBe('imported');
    if (imported.status !== 'imported') throw new Error('expected imported');
    expect(imported.document.pageCount).toBe(20);
    expect(imported.document.storedRelativePath).toBe('pdfs/Acoustic Songbook.pdf');

    // Duplicate import detection (even if copied under another filename)
    const duplicateCopy = path.join(fixturesDir, 'Renamed Copy.pdf');
    await fs.copyFile(songbookPdf, duplicateCopy);
    const dupRes = await deviceA.importPdf(duplicateCopy);
    expect(dupRes.status).toBe('duplicate');

    // Add 3 songs from the single PDF (including shared page 6)
    await deviceA.createSong({
      title: 'Song One',
      artist: 'Artist A',
      attachments: [{ id: 'a1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 6 }],
      capo: 0,
      sections: [{ id: 'sec1', name: 'Intro', page: 1, targetBpm: 90 }],
      notes: '',
    });
    await deviceA.createSong({
      title: 'Song Two',
      artist: 'Artist B',
      attachments: [{ id: 'a2', type: 'pdf', documentId: imported.document.id, startPage: 6, endPage: 12 }],
      capo: 2,
      key: { tonic: 'E', scaleId: 'natural-minor' },
      tuningId: 'half-step-down',
      targetBpm: 120,
      timeSignature: { beats: 4, unit: 4 },
      sections: [],
      notes: 'Watch the bridge.',
    });
    await deviceA.createSong({
      title: 'Song Three',
      artist: 'Artist C',
      attachments: [{ id: 'a3', type: 'pdf', documentId: imported.document.id, startPage: 13, endPage: 20 }],
      capo: 0,
      sections: [],
      notes: '',
    });

    const pdfFiles = await fs.readdir(path.join(libraryDir, 'pdfs'));
    expect(pdfFiles).toEqual(['Acoustic Songbook.pdf']);

    await deviceA.close();

    // Device B opens the same folder and sees all 3 songs and 1 document
    const deviceB = new LibraryStore('device-b');
    const openB = await deviceB.open(libraryDir, { disableAutoRefresh: true });
    expect(openB.status).toBe('opened');
    if (openB.status !== 'opened') throw new Error('expected opened');
    expect(openB.state.documents).toHaveLength(1);
    expect(openB.state.songs).toHaveLength(3);
    expect(openB.state.songs.map((s) => s.title).sort()).toEqual([
      'Song One',
      'Song Three',
      'Song Two',
    ]);
    await deviceB.close();
  });

  it('sanitizes filenames with forbidden chars and resolves case-insensitive collisions', async () => {
    const dirA = path.join(fixturesDir, 'a');
    const dirB = path.join(fixturesDir, 'b');
    await fs.mkdir(dirA, { recursive: true });
    await fs.mkdir(dirB, { recursive: true });

    // Windows cannot create a file with "?" in its name; sanitizePdfFilename is unit-tested separately
    const forbidden = process.platform === 'win32' ? '' : '?';
    const tricky1 = path.join(dirA, `Cafe\u0301${forbidden} Live.pdf`);
    const tricky2 = path.join(dirB, `cafe\u0301${forbidden} live.pdf`);
    await createSamplePdf(tricky1, 2, 'first-pdf');
    await createSamplePdf(tricky2, 3, 'second-pdf');

    const store = new LibraryStore('device-a');
    await store.open(libraryDir, { disableAutoRefresh: true });

    const r1 = await store.importPdf(tricky1);
    const r2 = await store.importPdf(tricky2);
    expect(r1.status).toBe('imported');
    expect(r2.status).toBe('imported');
    if (r1.status !== 'imported' || r2.status !== 'imported') throw new Error('expected imported');

    expect(r1.document.storedRelativePath).toBe('pdfs/Caf\u00e9 Live.pdf');
    expect(r2.document.storedRelativePath).toBe('pdfs/caf\u00e9 live-2.pdf');
    await store.close();
  });

  it('reports damaged song files, leaves them untouched, and loads every other song', async () => {
    const pdf = path.join(fixturesDir, 'Single.pdf');
    await createSamplePdf(pdf, 4, 'single');

    const store = new LibraryStore('device-a');
    await store.open(libraryDir, { disableAutoRefresh: true });
    const imported = await store.importPdf(pdf);
    if (imported.status !== 'imported') throw new Error('expected imported');

    await store.createSong({
      title: 'Healthy Song',
      artist: 'Good Artist',
      attachments: [{ id: 'a1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 4 }],
      capo: 0,
      sections: [],
      notes: '',
    });
    await store.close();

    // Write a deliberately damaged song file
    const damagedPath = path.join(libraryDir, 'songs', 'broken-song.json');
    const brokenContent = '{ "schemaVersion": 1, "id": "broken", "title": ';
    await fs.writeFile(damagedPath, brokenContent, 'utf8');

    const reopen = await store.open(libraryDir, { disableAutoRefresh: true });
    expect(reopen.status).toBe('opened');
    if (reopen.status !== 'opened') throw new Error('expected opened');
    expect(reopen.state.songs).toHaveLength(1);
    expect(reopen.state.songs[0]?.title).toBe('Healthy Song');
    expect(reopen.state.damagedFiles).toHaveLength(1);
    expect(reopen.state.damagedFiles[0]?.relativePath).toBe('songs/broken-song.json');

    // Damaged file must remain untouched on disk
    expect(await fs.readFile(damagedPath, 'utf8')).toBe(brokenContent);
    await store.close();
  });

  it('enforces lock warnings for active locks, allows force open, and ignores expired locks', async () => {
    const t0 = new Date('2026-12-23T10:00:00Z');
    const t30s = new Date('2026-12-23T10:00:30Z');
    const t3m = new Date('2026-12-23T10:03:00Z');

    const deviceA = new LibraryStore('device-a');
    const openA = await deviceA.open(libraryDir, {
      now: t0,
      disableAutoRefresh: true,
      hostInfo: { hostname: 'MacBook-Pro', platform: 'darwin' },
    });
    expect(openA.status).toBe('opened');

    // 30s later: Device B gets locked warning
    const deviceB = new LibraryStore('device-b');
    const blockedB = await deviceB.open(libraryDir, { now: t30s, disableAutoRefresh: true });
    expect(blockedB.status).toBe('locked');
    if (blockedB.status !== 'locked') throw new Error('expected locked');
    expect(blockedB.lock.hostname).toBe('MacBook-Pro');

    // Force open succeeds
    const forcedB = await deviceB.open(libraryDir, {
      now: t30s,
      force: true,
      disableAutoRefresh: true,
      hostInfo: { hostname: 'Windows-PC', platform: 'win32' },
    });
    expect(forcedB.status).toBe('opened');

    // Device A closing must NOT remove Device B's lock
    await deviceA.close();
    const lockRaw = JSON.parse(await fs.readFile(path.join(libraryDir, 'lock.json'), 'utf8'));
    expect(lockRaw.deviceId).toBe('device-b');

    // After > 2 minutes (expired lock), Device C opens automatically
    const deviceC = new LibraryStore('device-c');
    const openC = await deviceC.open(libraryDir, { now: t3m, disableAutoRefresh: true });
    expect(openC.status).toBe('opened');
    await deviceC.close();

    // Clean close removes lock.json
    await expect(fs.access(path.join(libraryDir, 'lock.json'))).rejects.toThrow();
  });

  it('refuses to write when library.json has a newer schemaVersion', async () => {
    await fs.mkdir(libraryDir, { recursive: true });
    await fs.writeFile(
      path.join(libraryDir, 'library.json'),
      JSON.stringify({ schemaVersion: 2, libraryId: 'lib-future', createdAt: '2026-12-23T00:00:00Z' }),
      'utf8'
    );

    const store = new LibraryStore('device-a');
    const res = await store.open(libraryDir, { disableAutoRefresh: true });
    expect(res.status).toBe('newer_schema');
    if (res.status !== 'newer_schema') throw new Error('expected newer_schema');
    expect(res.foundVersion).toBe(2);

    // Must not have written lock.json or created subdirectories
    await expect(fs.access(path.join(libraryDir, 'lock.json'))).rejects.toThrow();
  });

  it('blocks permanent deletion for songs with practice history and allows it when none exists', async () => {
    const pdf = path.join(fixturesDir, 'Practice.pdf');
    await createSamplePdf(pdf, 2, 'practice');

    const store = new LibraryStore('device-a');
    await store.open(libraryDir, { disableAutoRefresh: true });
    const imported = await store.importPdf(pdf);
    if (imported.status !== 'imported') throw new Error('expected imported');

    const songWithHistory = await store.createSong({
      title: 'Played Song',
      artist: 'Someone',
      attachments: [{ id: 'a1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 2 }],
      capo: 0,
      sections: [],
      notes: '',
    });
    const songWithoutHistory = await store.createSong({
      title: 'Unplayed Song',
      artist: 'Someone',
      attachments: [{ id: 'a2', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 2 }],
      capo: 0,
      sections: [],
      notes: '',
    });

    // Write a practice record for songWithHistory
    const sessionDir = path.join(libraryDir, 'sessions', 'device-a');
    await fs.mkdir(sessionDir, { recursive: true });
    const record = {
      schemaVersion: 1,
      id: 'rec-1',
      revision: 1,
      deleted: false,
      groupId: 'grp-1',
      deviceId: 'device-a',
      source: 'timer',
      activity: { type: 'song', songId: songWithHistory.id, sectionId: null },
      startedAt: '2026-12-23T05:00:00Z',
      localDate: '2026-12-23',
      activeSeconds: 300,
      tempoSegments: [],
      bestTempos: { perfect: null, clean: 100, sloppy: null },
      comment: '',
      updatedAt: '2026-12-23T05:05:00Z',
    };
    await fs.writeFile(
      path.join(sessionDir, '2026-12.jsonl'),
      `${JSON.stringify(record)}\n`,
      'utf8'
    );

    // Song with history cannot be deleted
    await expect(store.deleteSong(songWithHistory.id)).rejects.toThrow(/practice history/i);

    // Song without history can be deleted
    await store.deleteSong(songWithoutHistory.id);
    expect(store.getState()?.songs.map((s) => s.id)).toEqual([songWithHistory.id]);

    // Archiving still works on song with history
    const archived = await store.setSongArchived(songWithHistory.id, true);
    expect(archived.archived).toBe(true);

    await store.close();
  });

  it('persists local config separately per computer with a stable deviceId', async () => {
    const userData = path.join(tmpRoot, 'userData');
    const cfgStore = new LocalConfigStore(userData);
    const first = await cfgStore.load();
    expect(first.deviceId).toBeTruthy();
    expect(first.theme).toBe('light');

    await cfgStore.update((c) => ({ ...c, theme: 'dark', libraryPath: libraryDir }));

    const cfgStore2 = new LocalConfigStore(userData);
    const loaded = await cfgStore2.load();
    expect(loaded.deviceId).toBe(first.deviceId);
    expect(loaded.theme).toBe('dark');
    expect(loaded.libraryPath).toBe(libraryDir);
  });

  it('replaces an invalid or missing sidebar width without resetting the rest of the config', async () => {
    const userData = path.join(tmpRoot, 'userData');
    const configPath = path.join(userData, 'config.json');
    const first = await new LocalConfigStore(userData).update((c) => ({
      ...c,
      theme: 'dark',
      libraryPath: libraryDir,
      sidebarWidth: 420,
    }));
    expect((await new LocalConfigStore(userData).load()).sidebarWidth).toBe(420);

    for (const sidebarWidth of [undefined, null, 'wide', 0, 601, 300.5]) {
      await fs.writeFile(configPath, JSON.stringify({ ...first, sidebarWidth }), 'utf8');
      const loaded = await new LocalConfigStore(userData).load();
      expect(loaded).toEqual({ ...first, sidebarWidth: 310 });
    }
  });

  it('serializes concurrent config loads and updates without losing data or blocking after errors', async () => {
    const userData = path.join(tmpRoot, 'userData-concurrent');
    const cfgStore = new LocalConfigStore(userData);

    // Concurrent first loads must share the same fresh deviceId
    const [firstA, firstB] = await Promise.all([cfgStore.load(), cfgStore.load()]);
    expect(firstA.deviceId).toBe(firstB.deviceId);

    // Concurrent updates to different fields all persist
    await Promise.all([
      cfgStore.update((c) => ({ ...c, theme: 'dark' })),
      cfgStore.update((c) => ({ ...c, volume: 0.4 })),
      cfgStore.update((c) => ({ ...c, sidebarWidth: 420 })),
      cfgStore.update((c) => ({ ...c, libraryPath: libraryDir })),
    ]);

    const afterDiff = await cfgStore.load();
    expect(afterDiff.theme).toBe('dark');
    expect(afterDiff.volume).toBe(0.4);
    expect(afterDiff.sidebarWidth).toBe(420);
    expect(afterDiff.libraryPath).toBe(libraryDir);
    expect(await new LocalConfigStore(userData).load()).toEqual(afterDiff);

    // Concurrent updates to the same field: run in call order and last wins
    const sameFieldResults = await Promise.all([
      cfgStore.update((c) => ({ ...c, sidebarWidth: 280 })),
      cfgStore.update((c) => ({ ...c, sidebarWidth: 350 })),
      cfgStore.update((c) => ({ ...c, sidebarWidth: 480 })),
    ]);
    expect(sameFieldResults.map((r) => r.sidebarWidth)).toEqual([280, 350, 480]);
    expect((await cfgStore.load()).sidebarWidth).toBe(480);
    expect((await new LocalConfigStore(userData).load()).sidebarWidth).toBe(480);

    // A failed update rejects for its caller without blocking later updates
    const failing = cfgStore.update(() => {
      throw new Error('simulated config failure');
    });
    const afterFailure = cfgStore.update((c) => ({ ...c, theme: 'light' }));

    await expect(failing).rejects.toThrow('simulated config failure');
    await expect(afterFailure).resolves.toMatchObject({
      theme: 'light',
      volume: 0.4,
      sidebarWidth: 480,
      libraryPath: libraryDir,
    });
    expect(await new LocalConfigStore(userData).load()).toMatchObject({
      theme: 'light',
      volume: 0.4,
      sidebarWidth: 480,
      libraryPath: libraryDir,
    });
  });

  it('reads PDF byte ranges accurately and reports missing PDF files cleanly', async () => {
    const pdf = path.join(fixturesDir, 'RangeTest.pdf');
    await createSamplePdf(pdf, 5, 'range-test');
    const fullBytes = await fs.readFile(pdf);

    const store = new LibraryStore('device-a');
    await store.open(libraryDir, { disableAutoRefresh: true });
    const imported = await store.importPdf(pdf);
    if (imported.status !== 'imported') throw new Error('expected imported');

    const info = await store.getDocumentPdfInfo(imported.document.id);
    expect(info.fileSize).toBe(fullBytes.byteLength);

    const header = await store.readDocumentPdfRange(imported.document.id, 0, 8);
    expect(Buffer.from(header).toString('ascii')).toBe('%PDF-1.7');

    const tailStart = Math.max(0, fullBytes.byteLength - 64);
    const tail = await store.readDocumentPdfRange(
      imported.document.id,
      tailStart,
      fullBytes.byteLength
    );
    expect(Buffer.from(tail).equals(fullBytes.subarray(tailStart))).toBe(true);

    // Delete the underlying PDF on disk and verify clear PDF_MISSING error
    await store.close();
    await fs.unlink(path.join(libraryDir, imported.document.storedRelativePath));
    await store.open(libraryDir, { disableAutoRefresh: true });
    await expect(store.getDocumentPdfInfo(imported.document.id)).rejects.toThrow(/PDF_MISSING/);
    await store.close();
  });

  it('blocks deleting a custom tuning used by active or archived songs and allows it once unused', async () => {
    const pdf = path.join(fixturesDir, 'TuningUsage.pdf');
    await createSamplePdf(pdf, 2, 'tuning-usage');

    const store = new LibraryStore('device-a');
    await store.open(libraryDir, { disableAutoRefresh: true });
    const imported = await store.importPdf(pdf);
    if (imported.status !== 'imported') throw new Error('expected imported');

    const tunings = await store.saveCustomTuning({
      name: 'Open C',
      notes: ['C', 'G', 'C', 'G', 'C', 'E'],
      writtenShift: 0,
    });
    const openC = tunings[0]!;

    const song = await store.createSong({
      title: 'Archived Tuning Song',
      artist: 'Tester',
      attachments: [
        { id: 'att-tu', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 2 },
      ],
      tuningId: openC.id,
      capo: 0,
      sections: [],
      notes: '',
    });

    // Active song blocks deletion
    await expect(store.deleteCustomTuning(openC.id)).rejects.toThrow(/Archived Tuning Song/);

    // Archived song still blocks deletion
    await store.setSongArchived(song.id, true);
    await expect(store.deleteCustomTuning(openC.id)).rejects.toThrow(/Archived Tuning Song/);

    // Once the song no longer uses the tuning, deletion succeeds
    await store.updateSong({
      id: song.id,
      title: song.title,
      artist: song.artist,
      attachments: song.attachments,
      tuningId: 'standard',
      capo: 0,
      sections: [],
      notes: '',
      archived: true,
    });
    const remaining = await store.deleteCustomTuning(openC.id);
    expect(remaining).toHaveLength(0);
    await store.close();
  });

  it('debounces 60 rapid metronome setups into one write, preserves concurrent updates, no-ops empty flush, and recovers from failed writes', async () => {
    const userData = path.join(tmpRoot, 'user-data-debounced');
    await fs.mkdir(userData, { recursive: true });
    const cfgStore = new LocalConfigStore(userData, { metronomeSetupDelayMs: 40 });
    await cfgStore.load();

    const writeSpy = vi.spyOn(atomicWrite, 'writeJsonAtomic');
    try {
      // Flushing with nothing waiting does nothing
      await cfgStore.flushMetronomeSetup();
      expect(writeSpy).toHaveBeenCalledTimes(0);

      // 60 quick setups produce a single disk write with the last value
      const baseSetup = createDefaultMetronomeConfig();
      for (let i = 1; i <= 60; i += 1) {
        cfgStore.scheduleMetronomeSetupSave({ ...baseSetup, bpm: 100 + i });
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(writeSpy).toHaveBeenCalledTimes(1);
      // load() waits for a write that is still running on a slow disk
      await cfgStore.load();
      expect((await new LocalConfigStore(userData).load()).metronomeSetup?.bpm).toBe(160);

      // A waiting setup survives a theme change made meanwhile
      writeSpy.mockClear();
      cfgStore.scheduleMetronomeSetupSave({ ...baseSetup, bpm: 175 });
      await cfgStore.update((curr) => ({ ...curr, theme: 'dark' }));
      await cfgStore.flushMetronomeSetup();
      // The timer may have started this write already, leaving the flush nothing to wait for
      await cfgStore.load();
      const afterBoth = await new LocalConfigStore(userData).load();
      expect(afterBoth.theme).toBe('dark');
      expect(afterBoth.metronomeSetup?.bpm).toBe(175);

      // A failed write does not block later ones
      writeSpy.mockRejectedValueOnce(new Error('disk full'));
      cfgStore.scheduleMetronomeSetupSave({ ...baseSetup, bpm: 180 });
      await expect(cfgStore.flushMetronomeSetup()).rejects.toThrow('disk full');

      // Re-flushing without rescheduling retries the failed setup
      await cfgStore.flushMetronomeSetup();
      expect((await new LocalConfigStore(userData).load()).metronomeSetup?.bpm).toBe(180);

      // If a newer setup arrives while a write is failing, the newer setup is kept
      let rejectWrite!: (err: Error) => void;
      writeSpy.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectWrite = reject;
          })
      );
      cfgStore.scheduleMetronomeSetupSave({ ...baseSetup, bpm: 185 });
      const failingFlush = cfgStore.flushMetronomeSetup();
      // Wait for update() to reach writeJsonAtomic, then schedule a newer setup
      await new Promise((resolve) => setTimeout(resolve, 10));
      cfgStore.scheduleMetronomeSetupSave({ ...baseSetup, bpm: 190 });
      rejectWrite(new Error('transient write error'));
      await expect(failingFlush).rejects.toThrow('transient write error');

      await cfgStore.flushMetronomeSetup();
      expect((await new LocalConfigStore(userData).load()).metronomeSetup?.bpm).toBe(190);
    } finally {
      writeSpy.mockRestore();
    }
  });

  it('does not overwrite a newer flushed metronome setup when an older write fails', async () => {
    const userData = path.join(tmpRoot, 'user-data-older-write-fails');
    await fs.mkdir(userData, { recursive: true });
    const cfgStore = new LocalConfigStore(userData, { metronomeSetupDelayMs: 40 });
    await cfgStore.load();

    const baseSetup = createDefaultMetronomeConfig();
    const writeSpy = vi.spyOn(atomicWrite, 'writeJsonAtomic');
    try {
      let notifyWriteAStarted!: () => void;
      const writeAStarted = new Promise<void>((resolve) => {
        notifyWriteAStarted = resolve;
      });
      let rejectWriteA!: (err: Error) => void;
      writeSpy.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectWriteA = reject;
            notifyWriteAStarted();
          })
      );

      // Start flushing setup A and hold its write open
      cfgStore.scheduleMetronomeSetupSave({ ...baseSetup, bpm: 150 });
      const flushA = cfgStore.flushMetronomeSetup();
      await writeAStarted;

      // Schedule and flush newer setup B while A's write is still in progress
      cfgStore.scheduleMetronomeSetupSave({ ...baseSetup, bpm: 210 });
      const flushB = cfgStore.flushMetronomeSetup();

      // Reject A's write, wait for both flushes, then flush once more
      rejectWriteA(new Error('older write failed'));
      await expect(flushA).rejects.toThrow('older write failed');
      await flushB;
      await cfgStore.flushMetronomeSetup();

      expect((await new LocalConfigStore(userData).load()).metronomeSetup?.bpm).toBe(210);
    } finally {
      writeSpy.mockRestore();
    }
  });
});
