import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildLastPractisedBySongId,
  computePeriodTotals,
  computeSongProgress,
  filterPracticeHistory,
  getMondayWeekStartLocalDate,
} from '../../src/core/progress';
import type { PracticeRecord, SongRecord } from '../../src/core/schemas';
import { filterAndSortSongs } from '../../src/core/songFilter';
import { LibraryStore } from '../../src/main/storage/libraryStore';

const sampleSong: SongRecord = {
  schemaVersion: 1,
  id: 'song-1',
  title: 'Master of Etudes',
  artist: 'Guitarist',
  attachments: [{ id: 'att-1', type: 'pdf', documentId: 'doc-1', startPage: 12, endPage: 17 }],
  key: { tonic: 'E', scaleId: 'natural-minor' },
  tuningId: 'half-step-down',
  capo: 0,
  targetBpm: 120,
  timeSignature: { beats: 4, unit: 4 },
  sections: [
    { id: 'sec-intro', name: 'Intro', page: 12, targetBpm: 120 },
    { id: 'sec-solo', name: 'Solo', page: 15, targetBpm: 110 },
  ],
  notes: '',
  archived: false,
  updatedAt: '2026-12-23T05:00:00Z',
};

const fixedRecords: PracticeRecord[] = [
  // Sunday Dec 20 (previous week — week starts Monday Dec 21!)
  {
    schemaVersion: 1,
    id: 'r1',
    revision: 1,
    deleted: false,
    groupId: 'g1',
    deviceId: 'dev-a',
    source: 'timer',
    activity: { type: 'song', songId: 'song-1', sectionId: null },
    startedAt: '2026-12-20T10:00:00Z',
    localDate: '2026-12-20',
    activeSeconds: 600,
    tempoSegments: [{ bpm: 80, seconds: 600 }],
    bestTempos: { perfect: 80, clean: 85, sloppy: 105 },
    comment: '',
    updatedAt: '2026-12-20T10:10:00Z',
  },
  // Monday Dec 21 (this week + this month): whole song higher Perfect = 82, lower Clean = 80
  {
    schemaVersion: 1,
    id: 'r2',
    revision: 1,
    deleted: false,
    groupId: 'g2',
    deviceId: 'dev-a',
    source: 'timer',
    activity: { type: 'song', songId: 'song-1', sectionId: null },
    startedAt: '2026-12-21T10:00:00Z',
    localDate: '2026-12-21',
    activeSeconds: 300,
    tempoSegments: [{ bpm: 82, seconds: 300 }],
    bestTempos: { perfect: 82, clean: 80, sloppy: null },
    comment: '',
    updatedAt: '2026-12-21T10:05:00Z',
  },
  // Wednesday Dec 23 (this week + this month): Solo section only Sloppy = 100
  {
    schemaVersion: 1,
    id: 'r3',
    revision: 1,
    deleted: false,
    groupId: 'g3',
    deviceId: 'dev-a',
    source: 'timer',
    activity: { type: 'song', songId: 'song-1', sectionId: 'sec-solo' },
    startedAt: '2026-12-23T09:00:00Z',
    localDate: '2026-12-23',
    activeSeconds: 450,
    tempoSegments: [{ bpm: 100, seconds: 450 }],
    bestTempos: { perfect: null, clean: null, sloppy: 100 },
    comment: '',
    updatedAt: '2026-12-23T09:08:00Z',
  },
  // November record (all time only)
  {
    schemaVersion: 1,
    id: 'r4',
    revision: 1,
    deleted: false,
    groupId: 'g4',
    deviceId: 'dev-a',
    source: 'manual',
    activity: { type: 'exercise', name: 'Alternate picking' },
    startedAt: '2026-11-28T10:00:00Z',
    localDate: '2026-11-28',
    activeSeconds: 900,
    tempoSegments: [],
    bestTempos: { perfect: 110, clean: null, sloppy: null },
    comment: '',
    updatedAt: '2026-11-28T10:15:00Z',
  },
];

describe('Progress calculations against hand-calculated fixed sample', () => {
  it('computes Monday-start weekly total, monthly total, and all-time total accurately', () => {
    // Wednesday 2026-12-23 -> Monday is 2026-12-21
    const now = new Date(2026, 11, 23, 15, 0, 0);
    expect(getMondayWeekStartLocalDate(now)).toBe('2026-12-21');

    const totals = computePeriodTotals(fixedRecords, now);
    // This week (Dec 21..23): r2 (300) + r3 (450) = 750s (r1 on Sunday Dec 20 excluded!)
    expect(totals.thisWeekSeconds).toBe(750);
    // This month (Dec 01..23): r1 (600) + r2 (300) + r3 (450) = 1350s
    expect(totals.thisMonthSeconds).toBe(1350);
    // All time: 1350 + r4 (900) = 2250s
    expect(totals.allTimeSeconds).toBe(2250);
  });

  it('computes independent best tempos and progress to target (Sloppy never counts)', () => {
    const progress = computeSongProgress(sampleSong, fixedRecords);

    expect(progress.totalSeconds).toBe(1350);
    expect(progress.lastPractisedDate).toBe('2026-12-23');
    expect(progress.wholeSongSeconds).toBe(900);

    // Whole song: independent max across r1 & r2 -> Perfect 82, Clean 85, Sloppy 105
    expect(progress.wholeSongBestTempos).toEqual({
      perfect: 82,
      clean: 85,
      sloppy: 105,
    });
    // Progress uses max(Perfect=82, Clean=85) = 85 of 120 BPM (Sloppy 105 ignored!)
    expect(progress.wholeSongProgress.qualifyingBpm).toBe(85);
    expect(progress.wholeSongProgress.label).toBe('85 of 120 BPM');

    // Solo section: only Sloppy 100 -> no qualifying BPM, no progress to target!
    const solo = progress.sections.find((s) => s.sectionId === 'sec-solo')!;
    expect(solo.totalSeconds).toBe(450);
    expect(solo.bestTempos).toEqual({ perfect: null, clean: null, sloppy: 100 });
    expect(solo.progress.qualifyingBpm).toBeNull();
    expect(solo.progress.label).toBeNull();

    // Intro section: unpractised
    const intro = progress.sections.find((s) => s.sectionId === 'sec-intro')!;
    expect(intro.totalSeconds).toBe(0);
    expect(intro.progress.label).toBeNull();

    // Chart points sorted chronologically
    expect(progress.tempoChartPoints.map((p) => p.id)).toEqual(['r1', 'r2', 'r3']);
  });

  it('filters history by song/exercise and date range, and sorts songs by lastPractised', () => {
    expect(filterPracticeHistory(fixedRecords, { songId: '__exercise__' })).toHaveLength(1);
    expect(
      filterPracticeHistory(fixedRecords, { fromDate: '2026-12-21', toDate: '2026-12-23' })
    ).toHaveLength(2);

    const lastMap = buildLastPractisedBySongId(fixedRecords);
    const otherSong: SongRecord = { ...sampleSong, id: 'song-2', title: 'AAA Unpractised' };
    const sorted = filterAndSortSongs([otherSong, sampleSong], {
      query: '',
      includeArchived: false,
      sortBy: 'lastPractised',
      lastPractisedBySongId: lastMap,
    });
    expect(sorted.map((s) => s.id)).toEqual(['song-1', 'song-2']);
  });
});

describe('Backup restoration & 500-song / 10,000-record scale benchmark', () => {
  it('restores songs and practice records from a daily backup cleanly', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-progress-restore-'));
    try {
      const store = new LibraryStore('device-a');
      await store.open(tmpDir, { disableAutoRefresh: true, now: new Date('2026-12-22T08:00:00Z') });

      await fs.writeFile(
        path.join(tmpDir, 'songs', 'song-1.json'),
        JSON.stringify(sampleSong),
        'utf8'
      );
      await store.appendPracticeRecords([fixedRecords[0]!]);
      await store.close();

      // Next day launch triggers daily backup containing song-1.json & sessions/
      const storeDay2 = new LibraryStore('device-a');
      await storeDay2.open(tmpDir, {
        disableAutoRefresh: true,
        now: new Date('2026-12-23T08:00:00Z'),
      });
      await storeDay2.close();

      // Simulate accidental deletion of songs/ and sessions/
      await fs.rm(path.join(tmpDir, 'songs'), { recursive: true, force: true });
      await fs.rm(path.join(tmpDir, 'sessions'), { recursive: true, force: true });

      // Restore from backups/2026-12-23/ (per README instructions)
      const backupDir = path.join(tmpDir, 'backups', '2026-12-23');
      await fs.cp(path.join(backupDir, 'songs'), path.join(tmpDir, 'songs'), { recursive: true });
      await fs.cp(path.join(backupDir, 'sessions'), path.join(tmpDir, 'sessions'), {
        recursive: true,
      });

      const reopened = new LibraryStore('device-a');
      const res = await reopened.open(tmpDir, {
        disableAutoRefresh: true,
        now: new Date('2026-12-23T09:00:00Z'),
      });
      expect(res.status).toBe('opened');
      if (res.status === 'opened') {
        expect(res.state.songs).toHaveLength(1);
        expect(res.state.songs[0]?.title).toBe('Master of Etudes');
        expect(res.state.practiceRecords).toHaveLength(1);
        expect(res.state.practiceRecords[0]?.id).toBe('r1');
      }
      await reopened.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('loads 500 songs and 10,000 practice records well under 5 seconds', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-progress-scale-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'songs'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'documents'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'sessions', 'device-a'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'pdfs'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'backups', '2026-12-23'), { recursive: true });

      await fs.writeFile(
        path.join(tmpDir, 'library.json'),
        JSON.stringify({
          schemaVersion: 1,
          libraryId: 'scale-lib',
          createdAt: '2026-12-01T00:00:00Z',
        }),
        'utf8'
      );

      // Write 500 songs
      const songWrites: Promise<void>[] = [];
      for (let i = 0; i < 500; i += 1) {
        const song: SongRecord = {
          ...sampleSong,
          id: `song-${i}`,
          title: `Song ${String(i).padStart(3, '0')}`,
        };
        songWrites.push(
          fs.writeFile(path.join(tmpDir, 'songs', `song-${i}.json`), JSON.stringify(song), 'utf8')
        );
      }
      await Promise.all(songWrites);

      // Write 10,000 practice records across 10 monthly JSONL files (1,000 each)
      for (let m = 1; m <= 10; m += 1) {
        const month = String(m).padStart(2, '0');
        const lines: string[] = [];
        for (let j = 0; j < 1000; j += 1) {
          const idx = (m - 1) * 1000 + j;
          const day = String((j % 28) + 1).padStart(2, '0');
          const rec: PracticeRecord = {
            schemaVersion: 1,
            id: `rec-${idx}`,
            revision: 1,
            deleted: false,
            groupId: `grp-${idx}`,
            deviceId: 'device-a',
            source: 'timer',
            activity: { type: 'song', songId: `song-${idx % 500}`, sectionId: null },
            startedAt: `2026-${month}-${day}T10:00:00Z`,
            localDate: `2026-${month}-${day}`,
            activeSeconds: 300,
            tempoSegments: [{ bpm: 90 + (idx % 40), seconds: 300 }],
            bestTempos: { perfect: 90, clean: 100, sloppy: null },
            comment: '',
            updatedAt: `2026-${month}-${day}T10:05:00Z`,
          };
          lines.push(JSON.stringify(rec));
        }
        await fs.writeFile(
          path.join(tmpDir, 'sessions', 'device-a', `2026-${month}.jsonl`),
          `${lines.join('\n')}\n`,
          'utf8'
        );
      }

      const t0 = performance.now();
      const store = new LibraryStore('device-a');
      const opened = await store.open(tmpDir, {
        disableAutoRefresh: true,
        now: new Date('2026-12-23T10:00:00Z'),
      });
      expect(opened.status).toBe('opened');
      if (opened.status === 'opened') {
        expect(opened.state.songs).toHaveLength(500);
        expect(opened.state.practiceRecords).toHaveLength(10_000);
        const totals = computePeriodTotals(opened.state.practiceRecords);
        const lastMap = buildLastPractisedBySongId(opened.state.practiceRecords);
        expect(totals.allTimeSeconds).toBe(3_000_000);
        expect(Object.keys(lastMap)).toHaveLength(500);
      }
      const elapsedMs = performance.now() - t0;
      console.log(
        `[Progress Scale] 500 songs + 10,000 practice records loaded & aggregated in ${Math.round(elapsedMs)} ms (target < 5000 ms)`
      );
      expect(elapsedMs).toBeLessThan(5000);
      await store.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
