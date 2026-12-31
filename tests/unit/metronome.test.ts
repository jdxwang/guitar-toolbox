import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  clampBpm,
  createDefaultMetronomeConfig,
  cycleBeatAccent,
  getBeatsPerRow,
  getEffectiveBeatsPerBar,
  getSubdivisionOffsets,
  MetronomeScheduler,
  normalizeAccents,
  resolveSongInitialMetronome,
  supportsDottedQuarter,
  switchOnSpeedTrainer,
  TapTempoTracker,
} from '../../src/core/metronome';
import {
  MetronomePresetSchema,
  TimeSignatureSchema,
} from '../../src/core/schemas';
import { SaveMetronomePresetInputSchema } from '../../src/core/ipc';
import { LibraryStore } from '../../src/main/storage/libraryStore';

describe('MetronomeScheduler accuracy & drift', () => {
  it.each([20, 97, 120, 300])(
    'stays within 1 ms of ideal over 10 minutes at %d BPM with zero missed or doubled clicks',
    (bpm) => {
      const config = {
        ...createDefaultMetronomeConfig(),
        bpm,
        timeSignature: { beats: 4, unit: 4 as const },
        subdivision: 'none' as const,
        countInBars: 0,
      };
      const scheduler = new MetronomeScheduler(config);
      const startTime = 1.234;
      const durationSec = 600; // 10 minutes
      scheduler.start(startTime);

      const allClicks = [];
      // Simulate 25 ms scheduler ticks with 150 ms lookahead across 10 full minutes
      for (let t = startTime; t <= startTime + durationSec; t += 0.025) {
        const res = scheduler.advanceUntil(t + 0.15);
        allClicks.push(...res.clicks);
      }

      const clicksInWindow = allClicks.filter((c) => c.time <= startTime + durationSec + 1e-9);
      const expectedCount = Math.floor((durationSec * bpm) / 60) + 1;
      expect(clicksInWindow.length).toBe(expectedCount);

      let maxErrorMs = 0;
      for (let i = 0; i < clicksInWindow.length; i += 1) {
        const click = clicksInWindow[i]!;
        const ideal = startTime + (i * 60) / bpm;
        const errMs = Math.abs(click.time - ideal) * 1000;
        if (errMs > maxErrorMs) maxErrorMs = errMs;
        if (i > 0) {
          expect(click.time).toBeGreaterThan(clicksInWindow[i - 1]!.time);
        }
      }

      expect(maxErrorMs).toBeLessThan(1.0);
    }
  );

  it('does not miss or double clicks under irregular background timer jitter over 10 minutes', () => {
    const bpm = 120;
    const scheduler = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      bpm,
    });
    const startTime = 10.0;
    const durationSec = 600;
    scheduler.start(startTime);

    const clicks = [];
    // Simulate variable wakeups (25ms, 60ms, 140ms, 450ms)
    const steps = [0.025, 0.06, 0.14, 0.45, 0.025, 0.09];
    let now = startTime;
    let stepIdx = 0;
    while (now <= startTime + durationSec) {
      const res = scheduler.advanceUntil(now + 0.15);
      clicks.push(...res.clicks);
      now += steps[stepIdx % steps.length]!;
      stepIdx += 1;
    }
    clicks.push(...scheduler.advanceUntil(startTime + durationSec).clicks);

    const inWindow = clicks.filter((c) => c.time <= startTime + durationSec + 1e-9);
    // 10 minutes at 120 BPM = 1200 intervals = 1201 clicks (t=0..600 inclusive)
    expect(inWindow.length).toBe(1201);
    for (let i = 1; i < inWindow.length; i += 1) {
      const dt = inWindow[i]!.time - inWindow[i - 1]!.time;
      expect(Math.abs(dt - 0.5)).toBeLessThan(1e-9);
    }
  });
});

describe('Time signatures, beat units, accents, and subdivisions', () => {
  it('handles 4/4, 3/4, 7/8, and both 6/8 beat-unit options', () => {
    // 4/4
    expect(getEffectiveBeatsPerBar({ beats: 4, unit: 4 }, 'bottom')).toBe(4);
    expect(supportsDottedQuarter({ beats: 4, unit: 4 })).toBe(false);

    // 3/4
    expect(getEffectiveBeatsPerBar({ beats: 3, unit: 4 }, 'bottom')).toBe(3);

    // 7/8
    expect(getEffectiveBeatsPerBar({ beats: 7, unit: 8 }, 'bottom')).toBe(7);
    expect(supportsDottedQuarter({ beats: 7, unit: 8 })).toBe(false);

    // 6/8 eighth-note (bottom) vs dotted-quarter
    expect(supportsDottedQuarter({ beats: 6, unit: 8 })).toBe(true);
    expect(supportsDottedQuarter({ beats: 9, unit: 8 })).toBe(true);
    expect(supportsDottedQuarter({ beats: 12, unit: 8 })).toBe(true);
    expect(getEffectiveBeatsPerBar({ beats: 6, unit: 8 }, 'bottom')).toBe(6);
    expect(getEffectiveBeatsPerBar({ beats: 6, unit: 8 }, 'dotted-quarter')).toBe(2);
    expect(getEffectiveBeatsPerBar({ beats: 9, unit: 8 }, 'dotted-quarter')).toBe(3);
    expect(getEffectiveBeatsPerBar({ beats: 12, unit: 8 }, 'dotted-quarter')).toBe(4);

    // Verify 6/8 dotted-quarter at 60 BPM emits 2 beats per bar, 1.0s apart
    const sched = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      bpm: 60,
      timeSignature: { beats: 6, unit: 8 },
      beatUnit: 'dotted-quarter',
    });
    sched.start(0);
    const { clicks } = sched.advanceUntil(3.5);
    expect(clicks.map((c) => [c.barNumber, c.beatIndex, Number(c.time.toFixed(3))])).toEqual([
      [1, 0, 0],
      [1, 1, 1],
      [2, 0, 2],
      [2, 1, 3],
    ]);

    // Verify 6/8 bottom (eighth) at 120 BPM emits 6 beats per bar, 0.5s apart
    const schedEighth = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      bpm: 120,
      timeSignature: { beats: 6, unit: 8 },
      beatUnit: 'bottom',
    });
    schedEighth.start(0);
    const resEighth = schedEighth.advanceUntil(3.1);
    expect(resEighth.clicks.filter((c) => c.barNumber === 1)).toHaveLength(6);
    expect(resEighth.clicks[6]?.barNumber).toBe(2);
    expect(resEighth.clicks[6]?.time).toBeCloseTo(3.0, 9);
  });

  it('schedules tempo changes on the next beat and signature changes on the next bar', () => {
    const sched = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      bpm: 60, // 1.0s per beat
      timeSignature: { beats: 4, unit: 4 },
    });
    sched.start(0);

    // Advance through beat 0 (t=0) and beat 1 (t=1)
    const first = sched.advanceUntil(1.1);
    expect(first.clicks.map((c) => c.time)).toEqual([0, 1]);

    // Queue tempo change to 120 BPM (0.5s per beat) and signature change to 3/4 mid-bar
    sched.setBpm(120);
    sched.setTimeSignature({ beats: 3, unit: 4 }, 'bottom');

    // Remaining beats of bar 1 (beat 2 at t=2.0, beat 3 at t=2.5) should still be 4/4,
    // with beat 2 taking the new 120 BPM epoch so beat 3 lands at 2.5s!
    // Bar 2 starts at t=3.0s in 3/4 (beats 0, 1, 2 at 3.0, 3.5, 4.0) and bar 3 starts at t=4.5s.
    const rest = sched.advanceUntil(4.6);
    expect(
      rest.clicks.map((c) => ({
        bar: c.barNumber,
        beat: c.beatIndex,
        beatsInBar: c.beatsInBar,
        bpm: c.bpm,
        t: Number(c.time.toFixed(3)),
      }))
    ).toEqual([
      { bar: 1, beat: 2, beatsInBar: 4, bpm: 120, t: 2.0 },
      { bar: 1, beat: 3, beatsInBar: 4, bpm: 120, t: 2.5 },
      { bar: 2, beat: 0, beatsInBar: 3, bpm: 120, t: 3.0 },
      { bar: 2, beat: 1, beatsInBar: 3, bpm: 120, t: 3.5 },
      { bar: 2, beat: 2, beatsInBar: 3, bpm: 120, t: 4.0 },
      { bar: 3, beat: 0, beatsInBar: 3, bpm: 120, t: 4.5 },
    ]);
  });

  it('handles count-in, speed trainer (hold & stop), muted bars, accents, and subdivisions', () => {
    // Subdivisions
    expect(getSubdivisionOffsets('none')).toEqual([0]);
    expect(getSubdivisionOffsets('2')).toEqual([0, 0.5]);
    expect(getSubdivisionOffsets('3')).toEqual([0, 1 / 3, 2 / 3]);
    expect(getSubdivisionOffsets('4')).toEqual([0, 0.25, 0.5, 0.75]);
    expect(getSubdivisionOffsets('swing')).toEqual([0, 2 / 3]);
    expect(cycleBeatAccent('silent')).toBe('normal');
    expect(cycleBeatAccent('normal')).toBe('accent');
    expect(cycleBeatAccent('accent')).toBe('silent');

    // Count-in (1 bar) + Muted bars (play 1, mute 1) + silent beat 2 in 2/4
    const mutedSched = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      bpm: 60,
      timeSignature: { beats: 2, unit: 4 },
      accents: ['accent', 'silent'],
      countInBars: 1,
      mutedBars: { enabled: true, playBars: 1, muteBars: 1 },
    });
    mutedSched.start(0);
    // 4 bars total (count-in bar -1, main bar 1 play, main bar 2 mute, main bar 3 play) = 8 beats (t=0..7)
    const mRes = mutedSched.advanceUntil(7.1);
    expect(
      mRes.clicks.map((c) => ({
        bar: c.barNumber,
        countIn: c.isCountIn,
        muted: c.isMutedBar,
        audible: c.audible,
      }))
    ).toEqual([
      { bar: -1, countIn: true, muted: false, audible: true },
      { bar: -1, countIn: true, muted: false, audible: false },
      { bar: 1, countIn: false, muted: false, audible: true },
      { bar: 1, countIn: false, muted: false, audible: false },
      { bar: 2, countIn: false, muted: true, audible: false },
      { bar: 2, countIn: false, muted: true, audible: false },
      { bar: 3, countIn: false, muted: false, audible: true },
      { bar: 3, countIn: false, muted: false, audible: false },
    ]);

    // Speed trainer with endBehavior: 'stop'
    const trainerStop = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      timeSignature: { beats: 2, unit: 4 },
      countInBars: 1,
      speedTrainer: {
        enabled: true,
        startBpm: 60,
        endBpm: 120,
        stepBpm: 30,
        barsPerStep: 1,
        endBehavior: 'stop',
      },
    });
    trainerStop.start(0);
    // Count-in (2 beats @ 60 = 2s), bar 1 (2 beats @ 60 = 2s), bar 2 (2 beats @ 90 = 1.333s), bar 3 (2 beats @ 120 = 1s) -> stops at 6.333s
    const stopRes = trainerStop.advanceUntil(20);
    expect(stopRes.stopped).toBe(true);
    expect(trainerStop.isRunning()).toBe(false);
    expect(stopRes.clicks.map((c) => [c.barNumber, c.bpm])).toEqual([
      [-1, 60],
      [-1, 60],
      [1, 60],
      [1, 60],
      [2, 90],
      [2, 90],
      [3, 120],
      [3, 120],
    ]);

    // Speed trainer with endBehavior: 'hold'
    const trainerHold = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      timeSignature: { beats: 2, unit: 4 },
      speedTrainer: {
        enabled: true,
        startBpm: 100,
        endBpm: 120,
        stepBpm: 20,
        barsPerStep: 1,
        endBehavior: 'hold',
      },
    });
    trainerHold.start(0);
    const holdRes = trainerHold.advanceUntil(4.5);
    expect(holdRes.stopped).toBe(false);
    expect(trainerHold.isRunning()).toBe(true);
    expect(holdRes.clicks.filter((c) => c.barNumber === 1).every((c) => c.bpm === 100)).toBe(true);
    expect(holdRes.clicks.filter((c) => c.barNumber >= 2).every((c) => c.bpm === 120)).toBe(true);
  });
});

describe('TapTempoTracker and song tempo resolution', () => {
  it('averages recent taps, clamps BPM, and resets after 2 seconds', () => {
    const tracker = new TapTempoTracker();
    expect(tracker.tap(1000)).toBeNull();
    expect(tracker.tap(1500)).toBe(120); // 500ms -> 120 BPM
    expect(tracker.tap(2000)).toBe(120);
    // Pause > 2000 ms resets
    expect(tracker.tap(4500)).toBeNull();
    expect(tracker.tap(5100)).toBe(100); // 600ms -> 100 BPM
    expect(clampBpm(5)).toBe(20);
    expect(clampBpm(999)).toBe(300);
  });

  it('prefers last practised tempo over target tempo when opening a song', () => {
    expect(
      resolveSongInitialMetronome(
        { targetBpm: 120, timeSignature: { beats: 6, unit: 8 } },
        94
      )
    ).toEqual({ bpm: 94, timeSignature: { beats: 6, unit: 8 } });

    expect(
      resolveSongInitialMetronome({ targetBpm: 112, timeSignature: { beats: 3, unit: 4 } }, null)
    ).toEqual({ bpm: 112, timeSignature: { beats: 3, unit: 4 } });
  });
});

describe('LibraryStore metronome presets & last practised BPM', () => {
  it('saves, renames, reloads, and deletes presets in settings.json and reads last practised BPM', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-metro-store-'));
    try {
      const store = new LibraryStore('device-a');
      const opened = await store.open(tmpDir, { disableAutoRefresh: true });
      expect(opened.status).toBe('opened');

      const defaults = createDefaultMetronomeConfig();
      const afterSave = await store.saveMetronomePreset({
        name: 'Warmup 120',
        ...defaults,
        bpm: 124,
        timeSignature: { beats: 6, unit: 8 },
        beatUnit: 'dotted-quarter',
        accents: ['accent', 'normal'],
      });
      expect(afterSave).toHaveLength(1);
      expect(afterSave[0]?.name).toBe('Warmup 120');
      expect(afterSave[0]?.bpm).toBe(124);

      const presetId = afterSave[0]!.id;
      const afterRename = await store.renameMetronomePreset(presetId, 'Compound 6/8');
      expect(afterRename[0]?.name).toBe('Compound 6/8');

      // Write a practice session record to test lastPractisedBpmBySongId
      const sessionsDir = path.join(tmpDir, 'sessions', 'device-a');
      await fs.mkdir(sessionsDir, { recursive: true });
      const rec1 = {
        schemaVersion: 1,
        id: 'rec-1',
        revision: 1,
        deleted: false,
        groupId: 'grp-1',
        deviceId: 'device-a',
        source: 'timer',
        activity: { type: 'song', songId: 'song-abc', sectionId: null },
        startedAt: '2026-12-22T10:00:00Z',
        localDate: '2026-12-22',
        activeSeconds: 300,
        tempoSegments: [
          { bpm: 88, seconds: 150 },
          { bpm: 96, seconds: 150 },
        ],
        bestTempos: { perfect: 88, clean: 96, sloppy: null },
        comment: '',
        updatedAt: '2026-12-22T10:05:00Z',
      };
      await fs.writeFile(
        path.join(sessionsDir, '2026-12.jsonl'),
        `${JSON.stringify(rec1)}\n`,
        'utf8'
      );

      await store.close();

      // Reopen on another device and confirm preset + lastPractisedBpmBySongId persisted
      const store2 = new LibraryStore('device-b');
      const reopened = await store2.open(tmpDir, { disableAutoRefresh: true });
      expect(reopened.status).toBe('opened');
      if (reopened.status === 'opened') {
        expect(reopened.state.settings.metronomePresets).toHaveLength(1);
        expect(reopened.state.settings.metronomePresets[0]?.name).toBe('Compound 6/8');
        expect(reopened.state.lastPractisedBpmBySongId['song-abc']).toBe(96);
      }

      const afterDelete = await store2.deleteMetronomePreset(presetId);
      expect(afterDelete).toHaveLength(0);
      await store2.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Metronome redesign helpers, 24-beat support, trainer restart, and swing', () => {
  it('computes getBeatsPerRow for every count from 1 to 24', () => {
    const expected: Record<number, number> = {
      1: 1,
      2: 2,
      3: 3,
      4: 4,
      5: 5,
      6: 6,
      7: 7,
      8: 8,
      9: 9,
      10: 5,
      11: 8,
      12: 6,
      13: 8,
      14: 7,
      15: 5,
      16: 8,
      17: 8,
      18: 6,
      19: 8,
      20: 5,
      21: 6,
      22: 8,
      23: 8,
      24: 6,
    };
    for (let count = 1; count <= 24; count += 1) {
      expect(getBeatsPerRow(count), `count=${count}`).toBe(expected[count]);
    }
  });

  it('keeps existing beat states when changing from 4 to 24 beats and sets new beats to normal', () => {
    const initial = ['accent', 'silent', 'accent', 'normal'] as const;
    const expanded = normalizeAccents(24, initial);
    expect(expanded).toHaveLength(24);
    expect(expanded.slice(0, 4)).toEqual(['accent', 'silent', 'accent', 'normal']);
    expect(expanded.slice(4).every((a) => a === 'normal')).toBe(true);

    const sched = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      timeSignature: { beats: 4, unit: 4 },
      accents: [...initial],
    });
    sched.setTimeSignature({ beats: 24, unit: 4 });
    expect(sched.getConfig().timeSignature.beats).toBe(24);
    expect(sched.getConfig().accents).toEqual(expanded);
  });

  it('fills Start and adjusts End in switchOnSpeedTrainer', () => {
    const base = createDefaultMetronomeConfig().speedTrainer;

    // End above current tempo -> keep End
    expect(switchOnSpeedTrainer({ ...base, startBpm: 70, endBpm: 140 }, 100)).toMatchObject({
      enabled: true,
      startBpm: 100,
      endBpm: 140,
    });

    // End equal to current tempo -> tempo + 20
    expect(switchOnSpeedTrainer({ ...base, startBpm: 70, endBpm: 120 }, 120)).toMatchObject({
      enabled: true,
      startBpm: 120,
      endBpm: 140,
    });

    // End below current tempo -> tempo + 20
    expect(switchOnSpeedTrainer({ ...base, startBpm: 70, endBpm: 90 }, 120)).toMatchObject({
      enabled: true,
      startBpm: 120,
      endBpm: 140,
    });

    // Near and at MAX_BPM (290 and 300)
    expect(switchOnSpeedTrainer({ ...base, startBpm: 70, endBpm: 120 }, 290)).toMatchObject({
      enabled: true,
      startBpm: 290,
      endBpm: 300,
    });
    expect(switchOnSpeedTrainer({ ...base, startBpm: 70, endBpm: 120 }, 300)).toMatchObject({
      enabled: true,
      startBpm: 300,
      endBpm: 300,
    });
  });

  it('restarts trainer bar count when switched off and on between bars or mid-bar with no immediate speed change', () => {
    // Case A: switched off and on between bars
    const schedBetween = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      bpm: 60,
      timeSignature: { beats: 2, unit: 4 },
      speedTrainer: {
        enabled: true,
        startBpm: 60,
        endBpm: 120,
        stepBpm: 20,
        barsPerStep: 2,
        endBehavior: 'hold',
      },
    });
    schedBetween.start(0);
    // Bar 1 (t=0, 1) completes -> trainerBarsInStep is now 1, beatInBar is 0
    const b1 = schedBetween.advanceUntil(1.1);
    expect(b1.clicks.map((c) => [c.barNumber, c.bpm])).toEqual([
      [1, 60],
      [1, 60],
    ]);

    // Toggle off then on between bar 1 and bar 2
    schedBetween.updateOptions({
      speedTrainer: { ...schedBetween.getConfig().speedTrainer, enabled: false },
    });
    schedBetween.updateOptions({
      speedTrainer: { ...schedBetween.getConfig().speedTrainer, enabled: true },
    });
    expect(schedBetween.getActiveBpm()).toBe(60);

    // Must play 2 full bars (bars 2 and 3) at 60 BPM before stepping to 80 BPM on bar 4
    const restBetween = schedBetween.advanceUntil(7.1);
    const bpmByBarBetween = new Map<number, number>();
    for (const c of restBetween.clicks) {
      bpmByBarBetween.set(c.barNumber, c.bpm);
    }
    expect(bpmByBarBetween.get(2)).toBe(60);
    expect(bpmByBarBetween.get(3)).toBe(60);
    expect(bpmByBarBetween.get(4)).toBe(80);

    // Case B: switched on part-way through a main bar
    const schedMid = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      bpm: 60,
      timeSignature: { beats: 4, unit: 4 },
      speedTrainer: {
        enabled: false,
        startBpm: 60,
        endBpm: 120,
        stepBpm: 20,
        barsPerStep: 2,
        endBehavior: 'hold',
      },
    });
    schedMid.start(0);
    // Advance through beat 0 and beat 1 of bar 1 (mid-bar, beatInBar === 2)
    schedMid.advanceUntil(1.1);

    // Turn trainer on mid-bar: no speed change, rest of bar 1 does not count
    schedMid.updateOptions({
      speedTrainer: { ...schedMid.getConfig().speedTrainer, enabled: true },
    });
    expect(schedMid.getActiveBpm()).toBe(60);

    // Bar 1 finishes (beats 2, 3), then full bars 2 and 3 play at 60 BPM, then bar 4 steps to 80 BPM
    const restMid = schedMid.advanceUntil(13.1);
    const bpmByBarMid = new Map<number, number>();
    for (const c of restMid.clicks) {
      bpmByBarMid.set(c.barNumber, c.bpm);
    }
    expect(bpmByBarMid.get(1)).toBe(60);
    expect(bpmByBarMid.get(2)).toBe(60);
    expect(bpmByBarMid.get(3)).toBe(60);
    expect(bpmByBarMid.get(4)).toBe(80);
  });

  it.each([20, 300])(
    'plays swing at 0 and 2/3 of each beat at %d BPM without drifting',
    (bpm) => {
      const sched = new MetronomeScheduler({
        ...createDefaultMetronomeConfig(),
        bpm,
        timeSignature: { beats: 4, unit: 4 },
        subdivision: 'swing',
      });
      const start = 0.5;
      const beatsToTest = 120;
      const beatSec = 60 / bpm;
      sched.start(start);

      const allClicks = [];
      const endTime = start + beatsToTest * beatSec;
      for (let t = start; t <= endTime; t += Math.max(0.025, beatSec / 4)) {
        allClicks.push(...sched.advanceUntil(t + 0.15).clicks);
      }
      allClicks.push(...sched.advanceUntil(endTime).clicks);

      // Keep clicks for the first `beatsToTest` beats
      const inRange = allClicks.slice(0, beatsToTest * 2);
      expect(inRange).toHaveLength(beatsToTest * 2);

      let maxErrMs = 0;
      for (let b = 0; b < beatsToTest; b += 1) {
        const downbeat = inRange[b * 2]!;
        const offbeat = inRange[b * 2 + 1]!;
        expect(downbeat.isSubdivision).toBe(false);
        expect(offbeat.isSubdivision).toBe(true);
        const idealDown = start + b * beatSec;
        const idealOff = start + (b + 2 / 3) * beatSec;
        maxErrMs = Math.max(
          maxErrMs,
          Math.abs(downbeat.time - idealDown) * 1000,
          Math.abs(offbeat.time - idealOff) * 1000
        );
      }
      expect(maxErrMs).toBeLessThan(0.001);
    }
  );

  it('combines trainer, muted bars, off beats, and swing with silent off-beat subdivisions', () => {
    const sched = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      bpm: 60,
      timeSignature: { beats: 2, unit: 4 },
      accents: ['accent', 'silent'],
      subdivision: 'swing',
      speedTrainer: {
        enabled: true,
        startBpm: 60,
        endBpm: 80,
        stepBpm: 20,
        barsPerStep: 1,
        endBehavior: 'hold',
      },
      mutedBars: {
        enabled: true,
        playBars: 1,
        muteBars: 1,
      },
    });
    sched.start(0);
    // Bar 1 (play, 60 BPM): 2 beats * 2 clicks = 4 clicks
    // Bar 2 (mute, 80 BPM): 2 beats * 2 clicks = 4 clicks
    // Bar 3 (play, 80 BPM): 2 beats * 2 clicks = 4 clicks
    const res = sched.advanceUntil(5.1);

    const bar1 = res.clicks.filter((c) => c.barNumber === 1);
    const bar2 = res.clicks.filter((c) => c.barNumber === 2);
    const bar3 = res.clicks.filter((c) => c.barNumber === 3);

    expect(bar1).toHaveLength(4);
    expect(bar1.every((c) => c.bpm === 60 && !c.isMutedBar)).toBe(true);
    // Beat 0 (accent) has both downbeat and swing subdivision audible
    expect(bar1.filter((c) => c.beatIndex === 0).every((c) => c.audible)).toBe(true);
    // Beat 1 (silent/off) has NO audible clicks, including its swing subdivision
    expect(bar1.filter((c) => c.beatIndex === 1).every((c) => !c.audible)).toBe(true);

    // Bar 2 is muted and stepped to 80 BPM
    expect(bar2).toHaveLength(4);
    expect(bar2.every((c) => c.bpm === 80 && c.isMutedBar && !c.audible)).toBe(true);

    // Bar 3 is audible again on beat 0, silent on beat 1 (including subdivision)
    expect(bar3).toHaveLength(4);
    expect(bar3.every((c) => c.bpm === 80 && !c.isMutedBar)).toBe(true);
    expect(bar3.filter((c) => c.beatIndex === 0).every((c) => c.audible)).toBe(true);
    expect(bar3.filter((c) => c.beatIndex === 1).every((c) => !c.audible)).toBe(true);
  });

  it('loads silent/swing presets unchanged, saves/reloads 24-beat presets and songs, and rejects 25 beats', async () => {
    // Reject 25 beats in schemas
    expect(TimeSignatureSchema.safeParse({ beats: 24, unit: 4 }).success).toBe(true);
    expect(TimeSignatureSchema.safeParse({ beats: 25, unit: 4 }).success).toBe(false);

    const defaults = createDefaultMetronomeConfig();
    const accents24 = Array.from({ length: 24 }, (_, i) =>
      i === 0 ? 'accent' : i % 3 === 0 ? 'silent' : 'normal'
    ) as ('accent' | 'normal' | 'silent')[];
    const accents25 = [...accents24, 'normal'] as const;

    expect(
      SaveMetronomePresetInputSchema.safeParse({
        ...defaults,
        name: 'Valid 24',
        timeSignature: { beats: 24, unit: 8 },
        accents: accents24,
        subdivision: 'swing',
      }).success
    ).toBe(true);
    expect(
      SaveMetronomePresetInputSchema.safeParse({
        ...defaults,
        name: 'Invalid 25',
        timeSignature: { beats: 25, unit: 8 },
        accents: accents25,
      }).success
    ).toBe(false);
    expect(
      MetronomePresetSchema.safeParse({
        ...defaults,
        id: 'p25',
        name: 'Invalid 25',
        timeSignature: { beats: 24, unit: 8 },
        accents: accents25,
      }).success
    ).toBe(false);

    // Round-trip 24-beat preset (with silent + swing) and 24-beat song through LibraryStore
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-metro-24-'));
    try {
      const store = new LibraryStore('device-24');
      const opened = await store.open(tmpDir, { disableAutoRefresh: true });
      expect(opened.status).toBe('opened');

      await store.saveMetronomePreset({
        ...defaults,
        name: 'Odd 24 Shuffle',
        bpm: 108,
        timeSignature: { beats: 24, unit: 16 },
        accents: accents24,
        subdivision: 'swing',
      });

      const pdfDoc = await PDFDocument.create();
      pdfDoc.addPage([200, 200]);
      const pdfFile = path.join(tmpDir, 'etude.pdf');
      await fs.writeFile(pdfFile, await pdfDoc.save());
      const imported = await store.importPdf(pdfFile);
      expect(imported.status).toBe('imported');
      if (imported.status !== 'imported') throw new Error('PDF import failed');

      const song = await store.createSong({
        title: '24 Beat Etude',
        artist: 'Tester',
        attachments: [
          {
            id: 'att-24',
            type: 'pdf',
            documentId: imported.document.id,
            startPage: 1,
            endPage: 1,
          },
        ],
        capo: 0,
        timeSignature: { beats: 24, unit: 16 },
        sections: [],
        notes: '',
      });
      expect(song.timeSignature).toEqual({ beats: 24, unit: 16 });
      await store.close();

      const store2 = new LibraryStore('device-24-b');
      const reopened = await store2.open(tmpDir, { disableAutoRefresh: true });
      expect(reopened.status).toBe('opened');
      if (reopened.status === 'opened') {
        const preset = reopened.state.settings.metronomePresets[0];
        expect(preset?.name).toBe('Odd 24 Shuffle');
        expect(preset?.timeSignature).toEqual({ beats: 24, unit: 16 });
        expect(preset?.accents).toEqual(accents24);
        expect(preset?.subdivision).toBe('swing');
        expect(reopened.state.songs[0]?.timeSignature).toEqual({ beats: 24, unit: 16 });
      }
      await store2.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Phase 7: MetronomeScheduler click-by-click emission and rewindTo', () => {
  it('emits clicks one at a time up to horizon and matches one long call when split', () => {
    const config = {
      ...createDefaultMetronomeConfig(),
      bpm: 60, // 1.0s per beat -> subticks at 0, 0.25, 0.5, 0.75
      timeSignature: { beats: 4, unit: 4 as const },
      subdivision: '4' as const,
      countInBars: 1,
    };

    const single = new MetronomeScheduler(config);
    single.start(0);
    const allAtOnce = single.advanceUntil(6.6);

    const split = new MetronomeScheduler(config);
    split.start(0);
    const pieceByPiece = [];
    // First call at 0.15 should emit ONLY the downbeat at t=0, not the subtick at 0.25
    const first = split.advanceUntil(0.15);
    expect(first.clicks).toHaveLength(1);
    expect(first.clicks[0]?.time).toBe(0);
    pieceByPiece.push(...first.clicks);

    for (let h = 0.2; h <= 6.6 + 1e-9; h += 0.1) {
      pieceByPiece.push(...split.advanceUntil(h).clicks);
    }
    expect(pieceByPiece).toEqual(allAtOnce.clicks);
  });

  it('rewinds and replays identically across bar lines, count-in, muted bars, trainer step, trainer stop, and pending signature', () => {
    const makeScheduler = () =>
      new MetronomeScheduler({
        ...createDefaultMetronomeConfig(),
        bpm: 60,
        timeSignature: { beats: 2, unit: 4 },
        accents: ['accent', 'normal'],
        subdivision: '2',
        countInBars: 1,
        mutedBars: { enabled: true, playBars: 1, muteBars: 1 },
        speedTrainer: {
          enabled: true,
          startBpm: 60,
          endBpm: 120,
          stepBpm: 60,
          barsPerStep: 1,
          endBehavior: 'stop',
        },
      });

    // Reference run without rewind, with a pending signature queued during bar 1
    const ref = makeScheduler();
    ref.start(0);
    const refClicks = [];
    refClicks.push(...ref.advanceUntil(2.2).clicks); // into bar 1
    ref.setTimeSignature({ beats: 3, unit: 4 }, 'bottom');
    const refEnd = ref.advanceUntil(20);
    refClicks.push(...refEnd.clicks);
    expect(refEnd.stopped).toBe(true);

    // Rewind run: advance ahead, rewind to multiple checkpoints (count-in, bar line, muted bar,
    // trainer step, pending signature, and after trainer stop) and replay
    const testSched = makeScheduler();
    testSched.start(0);
    const out = [];

    // Emit into count-in + bar 1, then rewind to mid count-in (t=1.2)
    testSched.advanceUntil(2.6);
    testSched.rewindTo(1.2);
    // Keep only clicks <= 1.2 from initial run by re-running cleanly:
    const clean = makeScheduler();
    clean.start(0);
    const initial = clean.advanceUntil(1.2);
    out.push(...initial.clicks);

    // Advance from 1.2 to 2.2 on testSched
    const seg1 = testSched.advanceUntil(2.2);
    out.push(...seg1.clicks);
    // Queue pending signature at t=2.2
    testSched.setTimeSignature({ beats: 3, unit: 4 }, 'bottom');
    // Advance all the way to trainer stop (around t=5.5)
    const toStop = testSched.advanceUntil(20);
    expect(toStop.stopped).toBe(true);
    expect(testSched.isRunning()).toBe(false);

    // Rewind back before the trainer stop & before bar 2 (t=3.6)
    testSched.rewindTo(3.6);
    expect(testSched.isRunning()).toBe(true);
    out.push(...toStop.clicks.filter((c) => c.time <= 3.6 + 1e-9));

    // Replay from 3.6 to end
    const replayed = testSched.advanceUntil(20);
    expect(replayed.stopped).toBe(true);
    expect(replayed.stopTime).toBeCloseTo(refEnd.stopTime!, 9);
    out.push(...replayed.clicks);

    expect(out).toEqual(refClicks);
  });

  it('has no drift, gaps, or repeats over 10 minutes with a rewind every 25 ms', () => {
    const bpm = 120;
    const scheduler = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      bpm,
      subdivision: '2',
    });
    const startTime = 1.0;
    const durationSec = 600;
    scheduler.start(startTime);

    const played: { time: number; isSubdivision: boolean }[] = [];
    let queued: { time: number; isSubdivision: boolean }[] = [];
    // Every 25 ms: flush clicks that sounded by `now`, cancel queued clicks after `now`,
    // rewind to `now`, and re-queue up to `now + 0.15`.
    const totalSteps = Math.round(durationSec / 0.025);
    for (let step = 0; step <= totalSteps; step += 1) {
      const now = startTime + step * 0.025;
      for (const click of queued) {
        if (click.time <= now + 1e-9) {
          played.push(click);
        }
      }
      queued = [];
      scheduler.rewindTo(now);
      const res = scheduler.advanceUntil(now + 0.15);
      for (const click of res.clicks) {
        if (click.time <= now + 1e-9) {
          played.push({ time: click.time, isSubdivision: click.isSubdivision });
        } else {
          queued.push({ time: click.time, isSubdivision: click.isSubdivision });
        }
      }
    }

    // 120 BPM with 2 subdivisions = 4 clicks/sec => 2401 clicks in [1.0, 601.0]
    expect(played.length).toBe(2401);
    for (let i = 0; i < played.length; i += 1) {
      const ideal = startTime + i * 0.25;
      expect(Math.abs(played[i]!.time - ideal)).toBeLessThan(1e-9);
      expect(played[i]!.isSubdivision).toBe(i % 2 === 1);
    }
  });

  it('applies a subdivision change partway through a beat only to offsets still to come', () => {
    const sched = new MetronomeScheduler({
      ...createDefaultMetronomeConfig(),
      bpm: 60, // 1.0s per beat
      subdivision: 'none',
    });
    sched.start(0);

    // Emit downbeat at t=0
    const first = sched.advanceUntil(0.15);
    expect(first.clicks.map((c) => c.time)).toEqual([0]);

    // Switch to 4 subdivisions (0, 0.25, 0.5, 0.75) at t=0.1 -> should emit 0.25, 0.5, 0.75
    sched.rewindTo(0.1);
    sched.updateOptions({ subdivision: '4' });
    const mid = sched.advanceUntil(0.55);
    expect(mid.clicks.map((c) => c.time)).toEqual([0.25, 0.5]);

    // Switch to triplets (0, 1/3, 2/3) at t=0.55 (lastOffset=0.5) -> only 2/3 is still to come
    sched.rewindTo(0.55);
    sched.updateOptions({ subdivision: '3' });
    const rest = sched.advanceUntil(1.05);
    expect(rest.clicks.map((c) => Number(c.time.toFixed(4)))).toEqual([0.6667, 1]);
  });
});
