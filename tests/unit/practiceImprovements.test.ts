import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultMetronomeConfig,
  MetronomeScheduler,
  type MetronomeConfig,
} from '../../src/core/metronome';
import {
  formatLocalDate,
  mergePracticeRecords,
  moveStartedAtToLocalDate,
  PracticeTimerEngine,
} from '../../src/core/practiceTracker';
import {
  buildLastPractisedBySongId,
  computeSongProgress,
  computeTempoChartLayout,
  filterTempoChartPoints,
  REMOVED_SECTIONS_ID,
} from '../../src/core/progress';
import type { PracticeRecord, SongRecord } from '../../src/core/schemas';
import { LocalConfigStore } from '../../src/main/storage/localConfig';

describe('Phase 4: Local config resilience (#22)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-local-config-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('keeps all valid fields when one field has a bad value, without creating a backup', async () => {
    const configPath = path.join(tmpDir, 'config.json');
    await fs.writeFile(
      configPath,
      JSON.stringify({
        deviceId: 'dev-keep-me',
        libraryPath: 'C:/Music/Library',
        theme: 'dark',
        volume: 'too-loud', // invalid
        sidebarWidth: 340,
        sortBy: 'artist',
        songViewState: {
          'song-ok': { page: 3, zoom: 1.25, viewMode: 'single', zoomMode: 'custom' },
        },
      }),
      'utf8'
    );

    const store = new LocalConfigStore(tmpDir);
    const cfg = await store.load();

    expect(cfg.deviceId).toBe('dev-keep-me');
    expect(cfg.libraryPath).toBe('C:/Music/Library');
    expect(cfg.theme).toBe('dark');
    expect(cfg.volume).toBe(0.8); // fell back to default
    expect(cfg.sidebarWidth).toBe(340);
    expect(cfg.sortBy).toBe('artist');
    expect(cfg.songViewState['song-ok']).toEqual({
      page: 3,
      zoom: 1.25,
      viewMode: 'single',
      zoomMode: 'custom',
    });

    const files = await fs.readdir(tmpDir);
    expect(files.filter((f) => f.includes('.corrupt-'))).toEqual([]);
  });

  it('drops only a single bad songViewState entry and keeps valid ones', async () => {
    const configPath = path.join(tmpDir, 'config.json');
    await fs.writeFile(
      configPath,
      JSON.stringify({
        deviceId: 'dev-views',
        libraryPath: null,
        theme: 'light',
        volume: 0.6,
        songViewState: {
          'song-bad': { page: 0, zoom: 1, viewMode: 'single' }, // invalid page
          'song-good': { page: 4, zoom: 1.5, viewMode: 'fit-width', zoomMode: 'fit-width' },
        },
      }),
      'utf8'
    );

    const store = new LocalConfigStore(tmpDir);
    const cfg = await store.load();

    expect(cfg.deviceId).toBe('dev-views');
    expect(cfg.songViewState['song-bad']).toBeUndefined();
    expect(cfg.songViewState['song-good']).toEqual({
      page: 4,
      zoom: 1.5,
      viewMode: 'fit-width',
      zoomMode: 'fit-width',
    });
  });

  it('loads an older config without Phase 4 fields cleanly', async () => {
    const configPath = path.join(tmpDir, 'config.json');
    await fs.writeFile(
      configPath,
      JSON.stringify({
        deviceId: 'dev-legacy',
        libraryPath: '/my/library',
        theme: 'dark',
        volume: 0.75,
        songViewState: {},
      }),
      'utf8'
    );

    const store = new LocalConfigStore(tmpDir);
    const cfg = await store.load();

    expect(cfg.deviceId).toBe('dev-legacy');
    expect(cfg.sortBy).toBe('title');
    expect(cfg.selectedSong).toBeNull();
    expect(cfg.fretboardDisplay.fretCount).toBe(22);
    expect(cfg.metronomeSetup).toBeNull();
  });

  it('backs up damaged JSON before resetting local config', async () => {
    const configPath = path.join(tmpDir, 'config.json');
    await fs.writeFile(configPath, '{ broken json', 'utf8');

    const store = new LocalConfigStore(tmpDir);
    const cfg = await store.load();

    expect(cfg.deviceId).toBeTruthy();
    expect(cfg.libraryPath).toBeNull();

    const files = await fs.readdir(tmpDir);
    const backups = files.filter((f) => f.startsWith('config.json.corrupt-'));
    expect(backups).toHaveLength(1);
    const backupContent = await fs.readFile(path.join(tmpDir, backups[0]!), 'utf8');
    expect(backupContent).toBe('{ broken json');
  });

  it('does not treat a read error as corruption or overwrite config.json', async () => {
    const configPath = path.join(tmpDir, 'config.json');
    const originalContent = JSON.stringify({ deviceId: 'dev-intact', theme: 'dark' });
    await fs.writeFile(configPath, originalContent, 'utf8');

    const err = Object.assign(new Error('Permission denied'), { code: 'EACCES' });
    const spy = vi.spyOn(fs, 'readFile').mockRejectedValueOnce(err);

    const store = new LocalConfigStore(tmpDir);
    await expect(store.load()).rejects.toThrow('Permission denied');
    spy.mockRestore();

    const files = await fs.readdir(tmpDir);
    expect(files.filter((f) => f.includes('.corrupt-'))).toEqual([]);
    expect(await fs.readFile(configPath, 'utf8')).toBe(originalContent);
  });
});

describe('Phase 4: Recent tempo order (#24)', () => {
  it('moves a returned-to tempo to the end of tempoSegments (100 -> 120 -> 100)', () => {
    const timer = new PracticeTimerEngine();
    const t0 = Date.parse('2026-12-30T10:00:00Z');
    timer.start({ type: 'song', songId: 'song-1', sectionId: null }, t0, 100);
    timer.tick(t0 + 60_000); // 60s at 100 BPM
    timer.setMetronomeState(true, 120, t0 + 60_000);
    timer.tick(t0 + 70_000); // 10s at 120 BPM
    timer.setMetronomeState(true, 100, t0 + 70_000);
    timer.tick(t0 + 100_000); // 30s back at 100 BPM

    const drafts = timer.stop(t0 + 100_000);
    expect(drafts).toHaveLength(1);
    const segments = drafts[0]!.tempoSegments;
    expect(segments).toEqual([
      { bpm: 120, seconds: 10 },
      { bpm: 100, seconds: 90 },
    ]);
    expect(segments[segments.length - 1]!.bpm).toBe(100);
  });
});

describe('Phase 4: Speed trainer preset ramp (#25)', () => {
  it('starts from startBpm and ramps identically whether loaded while playing or stopped', () => {
    const presetConfig: MetronomeConfig = {
      ...createDefaultMetronomeConfig(),
      bpm: 120, // saved at endBpm!
      timeSignature: { beats: 4, unit: 4 },
      speedTrainer: {
        enabled: true,
        startBpm: 80,
        endBpm: 120,
        stepBpm: 10,
        barsPerStep: 1,
        endBehavior: 'hold',
      },
    };

    // Case A: loaded while stopped, then started
    const stoppedSched = new MetronomeScheduler(createDefaultMetronomeConfig());
    stoppedSched.applyConfig(presetConfig);
    stoppedSched.start(0);
    const stoppedClicks = stoppedSched.advanceUntil(10).clicks.filter((c) => !c.isSubdivision);
    const stoppedBarBpms = [
      stoppedClicks[0]!.bpm, // bar 1 beat 1
      stoppedClicks[4]!.bpm, // bar 2 beat 1
      stoppedClicks[8]!.bpm, // bar 3 beat 1
    ];
    expect(stoppedBarBpms).toEqual([80, 90, 100]);

    // Case B: loaded while already playing at 120 BPM (bar boundary)
    const runningSched = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      bpm: 120,
    });
    runningSched.start(0);
    // Advance 1 bar at 120 BPM (4 beats = 2.0s)
    runningSched.advanceUntil(1.9);
    runningSched.applyConfig(presetConfig);
    const afterLoadClicks = runningSched
      .advanceUntil(12)
      .clicks.filter((c) => !c.isSubdivision);
    const runningBarBpms = [
      afterLoadClicks[0]!.bpm, // bar 1 after load
      afterLoadClicks[4]!.bpm, // bar 2 after load
      afterLoadClicks[8]!.bpm, // bar 3 after load
    ];
    expect(runningBarBpms).toEqual([80, 90, 100]);
  });
});

describe('Phase 4: Moving a record date (#23)', () => {
  it('moves startedAt to the new local date while preserving local time of day', () => {
    const orig = new Date(2026, 11, 25, 14, 35, 12, 0).toISOString();
    const movedIso = moveStartedAtToLocalDate(orig, '2026-12-20');
    const moved = new Date(movedIso);

    expect(formatLocalDate(moved)).toBe('2026-12-20');
    expect(moved.getHours()).toBe(14);
    expect(moved.getMinutes()).toBe(35);
    expect(moved.getSeconds()).toBe(12);
  });

  it('reorders records and updates lastPractised when moved to an earlier date', () => {
    const recA: PracticeRecord = {
      schemaVersion: 1,
      id: 'rec-a',
      revision: 1,
      deleted: false,
      groupId: 'g-a',
      deviceId: 'dev-1',
      source: 'timer',
      activity: { type: 'song', songId: 'song-1', sectionId: null },
      startedAt: new Date(2026, 11, 22, 10, 0, 0).toISOString(),
      localDate: '2026-12-22',
      activeSeconds: 300,
      tempoSegments: [{ bpm: 100, seconds: 300 }],
      bestTempos: { perfect: 100, clean: null, sloppy: null },
      comment: '',
      updatedAt: '2026-12-22T10:05:00Z',
    };
    const recBMovedEarlier: PracticeRecord = {
      ...recA,
      id: 'rec-b',
      groupId: 'g-b',
      startedAt: moveStartedAtToLocalDate(
        new Date(2026, 11, 25, 18, 0, 0).toISOString(),
        '2026-12-18'
      ),
      localDate: '2026-12-18',
      tempoSegments: [{ bpm: 120, seconds: 300 }],
      bestTempos: { perfect: 120, clean: null, sloppy: null },
      updatedAt: '2026-12-25T18:05:00Z',
    };

    const merged = mergePracticeRecords([recA, recBMovedEarlier]);
    expect(merged.map((r) => r.id)).toEqual(['rec-a', 'rec-b']);

    const lastMap = buildLastPractisedBySongId(merged);
    expect(lastMap['song-1']).toBe(recA.startedAt);
  });
});

describe('Phase 4: Removed sections (#26) & Tempo Over Time chart (#16, #27)', () => {
  const song: SongRecord = {
    schemaVersion: 1,
    id: 'song-1',
    title: 'Test Song',
    artist: 'Artist',
    attachments: [{ id: 'att-1', type: 'pdf', documentId: 'doc-1', startPage: 1, endPage: 2 }],
    capo: 0,
    targetBpm: 120,
    sections: [{ id: 'sec-intro', name: 'Intro', page: 1, targetBpm: 110 }],
    notes: '',
    archived: false,
    updatedAt: '2026-12-20T00:00:00Z',
  };

  function makeRecord(overrides: Partial<PracticeRecord>): PracticeRecord {
    return {
      schemaVersion: 1,
      id: 'r1',
      revision: 1,
      deleted: false,
      groupId: 'g1',
      deviceId: 'dev-1',
      source: 'timer',
      activity: { type: 'song', songId: 'song-1', sectionId: null },
      startedAt: '2026-12-01T10:00:00Z',
      localDate: '2026-12-01',
      activeSeconds: 300,
      tempoSegments: [],
      bestTempos: { perfect: null, clean: null, sloppy: null },
      comment: '',
      updatedAt: '2026-12-01T10:05:00Z',
      ...overrides,
    };
  }

  it('groups practice from removed sections so row totals add up to song total', () => {
    const records = [
      makeRecord({ id: 'r1', activeSeconds: 200, activity: { type: 'song', songId: 'song-1', sectionId: null } }),
      makeRecord({ id: 'r2', activeSeconds: 150, activity: { type: 'song', songId: 'song-1', sectionId: 'sec-intro' } }),
      makeRecord({
        id: 'r3',
        activeSeconds: 180,
        activity: { type: 'song', songId: 'song-1', sectionId: 'sec-deleted-solo' },
        bestTempos: { perfect: null, clean: 95, sloppy: null },
      }),
    ];

    const summary = computeSongProgress(song, records);
    expect(summary.totalSeconds).toBe(530);
    const rowSum =
      summary.wholeSongSeconds + summary.sections.reduce((acc, s) => acc + s.totalSeconds, 0);
    expect(rowSum).toBe(summary.totalSeconds);

    const removedRow = summary.sections.find((s) => s.sectionId === REMOVED_SECTIONS_ID);
    expect(removedRow).toBeDefined();
    expect(removedRow!.name).toBe('Removed sections');
    expect(removedRow!.totalSeconds).toBe(180);
    expect(removedRow!.bestTempos.clean).toBe(95);

    const removedPoints = filterTempoChartPoints(summary.tempoChartPoints, REMOVED_SECTIONS_ID);
    expect(removedPoints).toHaveLength(1);
    expect(removedPoints[0]!.clean).toBe(95);
  });

  it('handles one session, several on one day, a long gap, section-only practice, and unrated sessions', () => {
    // 1. One session (unrated, metronome only)
    const oneRec = [
      makeRecord({
        id: 'unrated-1',
        startedAt: '2026-12-01T10:00:00Z',
        localDate: '2026-12-01',
        tempoSegments: [{ bpm: 92, seconds: 300 }],
      }),
    ];
    const oneSummary = computeSongProgress(song, oneRec);
    const onePoints = filterTempoChartPoints(oneSummary.tempoChartPoints, '');
    expect(onePoints).toHaveLength(1);
    expect(onePoints[0]!.highestMetronomeBpm).toBe(92);
    const oneLayout = computeTempoChartLayout(onePoints, 500);
    expect(oneLayout.xPositions).toEqual([250]);
    expect(oneLayout.xTicks).toEqual([{ x: 250, localDate: '2026-12-01' }]);

    // 2. Several sessions on one day
    const sameDayRecs = [
      makeRecord({
        id: 's1',
        startedAt: '2026-12-05T09:00:00Z',
        localDate: '2026-12-05',
        bestTempos: { perfect: 80, clean: null, sloppy: null },
      }),
      makeRecord({
        id: 's2',
        startedAt: '2026-12-05T15:00:00Z',
        localDate: '2026-12-05',
        bestTempos: { perfect: 90, clean: null, sloppy: null },
      }),
      makeRecord({
        id: 's3',
        startedAt: '2026-12-05T21:00:00Z',
        localDate: '2026-12-05',
        bestTempos: { perfect: 95, clean: null, sloppy: null },
      }),
    ];
    const sameDayPoints = filterTempoChartPoints(
      computeSongProgress(song, sameDayRecs).tempoChartPoints,
      ''
    );
    const sameDayLayout = computeTempoChartLayout(sameDayPoints, 500);
    expect(sameDayLayout.xPositions[0]).toBe(0);
    expect(sameDayLayout.xPositions[1]).toBe(250);
    expect(sameDayLayout.xPositions[2]).toBe(500);
    expect(sameDayLayout.xTicks).toEqual([{ x: 250, localDate: '2026-12-05' }]);

    // 3. Long gap (Dec 1, Dec 2, Dec 31 -> Dec 2 is near left, not middle)
    const gapRecs = [
      makeRecord({
        id: 'g1',
        startedAt: '2026-12-01T12:00:00Z',
        localDate: '2026-12-01',
        bestTempos: { perfect: 80, clean: null, sloppy: null },
      }),
      makeRecord({
        id: 'g2',
        startedAt: '2026-12-02T12:00:00Z',
        localDate: '2026-12-02',
        bestTempos: { perfect: 85, clean: null, sloppy: null },
      }),
      makeRecord({
        id: 'g3',
        startedAt: '2026-12-31T12:00:00Z',
        localDate: '2026-12-31',
        bestTempos: { perfect: 110, clean: null, sloppy: null },
      }),
    ];
    const gapPoints = filterTempoChartPoints(
      computeSongProgress(song, gapRecs).tempoChartPoints,
      ''
    );
    const gapLayout = computeTempoChartLayout(gapPoints, 600);
    expect(gapLayout.xPositions[0]).toBe(0);
    expect(gapLayout.xPositions[1]).toBeCloseTo(20, 1); // 1/30 of 600
    expect(gapLayout.xPositions[2]).toBe(600);
    expect(gapLayout.xTicks.length).toBeGreaterThanOrEqual(3);

    // 4. Song practised only by section
    const secOnlyRecs = [
      makeRecord({
        id: 'sec-1',
        activity: { type: 'song', songId: 'song-1', sectionId: 'sec-intro' },
        bestTempos: { perfect: 100, clean: null, sloppy: null },
      }),
    ];
    const secOnlySummary = computeSongProgress(song, secOnlyRecs);
    expect(filterTempoChartPoints(secOnlySummary.tempoChartPoints, '')).toEqual([]);
    expect(filterTempoChartPoints(secOnlySummary.tempoChartPoints, 'sec-intro')).toHaveLength(1);
  });
});
