import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultMetronomeConfig } from '../../src/core/metronome';
import { MetronomeAudioEngine, type VisualBeatState } from '../../src/renderer/lib/metronomeAudio';

interface RecordedSource {
  buffer: unknown;
  playbackRate: { value: number };
  startTime: number | null;
  stopTime: number | null;
  stoppedImmediately: boolean;
  disconnected: boolean;
  gainNode: RecordedGain | null;
  onended: (() => void) | null;
}

interface RecordedGain {
  gain: {
    value: number;
    ramps: Array<{ type: 'linear' | 'set' | 'target'; value: number; time: number }>;
    cancelScheduledValues: ReturnType<typeof vi.fn>;
    setValueAtTime: ReturnType<typeof vi.fn>;
    linearRampToValueAtTime: ReturnType<typeof vi.fn>;
    setTargetAtTime: ReturnType<typeof vi.fn>;
  };
  connectedTo: unknown;
  disconnected: boolean;
}

describe('Phase 7: MetronomeAudioEngine click-by-click scheduling and cancellation', () => {
  let fakeNow = 0;
  let rafCallback: FrameRequestCallback | null = null;
  let intervalCallback: (() => void) | null = null;
  let pendingTimeouts: Array<() => void> = [];
  let sources: RecordedSource[] = [];
  let gains: RecordedGain[] = [];
  let resumeGate: Promise<void> | null = null;
  let initialCtxState: 'running' | 'suspended' = 'running';
  let offlineRenderCount = 0;
  let offlineRenderError: Error | null = null;

  function activeSources(): RecordedSource[] {
    return sources.filter((s) => !s.stoppedImmediately && s.startTime !== null);
  }

  function advanceClock(targetTime: number, step = 0.025): void {
    while (fakeNow < targetTime - 1e-9) {
      fakeNow = Math.min(targetTime, fakeNow + step);
      intervalCallback?.();
      rafCallback?.(fakeNow * 1000);
    }
  }

  beforeEach(() => {
    fakeNow = 0;
    rafCallback = null;
    intervalCallback = null;
    pendingTimeouts = [];
    sources = [];
    gains = [];
    resumeGate = null;
    initialCtxState = 'running';
    offlineRenderCount = 0;
    offlineRenderError = null;

    class FakeAudioContext {
      sampleRate = 48000;
      state = initialCtxState;
      destination = { kind: 'destination' };
      get currentTime() {
        return fakeNow;
      }
      async resume() {
        if (resumeGate) {
          await resumeGate;
        }
        this.state = 'running';
      }
      close() {
        return Promise.resolve();
      }
      createGain() {
        const ramps: Array<{ type: 'linear' | 'set' | 'target'; value: number; time: number }> = [];
        const record: RecordedGain = {
          gain: {
            value: 1,
            ramps,
            cancelScheduledValues: vi.fn(),
            setValueAtTime: vi.fn((v: number, t: number) => {
              ramps.push({ type: 'set', value: v, time: t });
            }),
            linearRampToValueAtTime: vi.fn((v: number, t: number) => {
              ramps.push({ type: 'linear', value: v, time: t });
            }),
            setTargetAtTime: vi.fn((v: number, t: number) => {
              ramps.push({ type: 'target', value: v, time: t });
            }),
          },
          connectedTo: null,
          disconnected: false,
        };
        gains.push(record);
        return {
          gain: record.gain,
          connect: vi.fn((dest: unknown) => {
            record.connectedTo = dest;
          }),
          disconnect: vi.fn(() => {
            record.disconnected = true;
          }),
          __record: record,
        };
      }
      createBuffer(_channels: number, length: number) {
        return { getChannelData: () => new Float32Array(length) };
      }
      createBufferSource() {
        const record: RecordedSource = {
          buffer: null,
          playbackRate: { value: 1 },
          startTime: null,
          stopTime: null,
          stoppedImmediately: false,
          disconnected: false,
          gainNode: null,
          onended: null,
        };
        sources.push(record);
        return {
          get buffer() {
            return record.buffer;
          },
          set buffer(b: unknown) {
            record.buffer = b;
          },
          playbackRate: record.playbackRate,
          get onended() {
            return record.onended;
          },
          set onended(fn: (() => void) | null) {
            record.onended = fn;
          },
          connect: vi.fn((dest: { __record?: RecordedGain }) => {
            if (dest && dest.__record) {
              record.gainNode = dest.__record;
            }
          }),
          disconnect: vi.fn(() => {
            record.disconnected = true;
          }),
          start: vi.fn((when = 0) => {
            record.startTime = when;
          }),
          stop: vi.fn((when?: number) => {
            if (when === undefined) {
              record.stoppedImmediately = true;
            } else {
              record.stopTime = when;
            }
          }),
        };
      }
    }

    class FakeOfflineAudioContext {
      sampleRate: number;
      length: number;
      destination = {};
      constructor(_channels: number, length: number, sampleRate: number) {
        this.length = length;
        this.sampleRate = sampleRate;
      }
      createGain() {
        return {
          gain: {
            value: 1,
            setValueAtTime: vi.fn(),
            linearRampToValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
          },
          connect: vi.fn(),
        };
      }
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        };
      }
      createBuffer(_channels: number, length: number) {
        return { getChannelData: () => new Float32Array(length) };
      }
      createBufferSource() {
        return { buffer: null, connect: vi.fn(), start: vi.fn(), stop: vi.fn() };
      }
      createBiquadFilter() {
        return {
          type: 'bandpass',
          frequency: { setValueAtTime: vi.fn() },
          Q: { setValueAtTime: vi.fn() },
          connect: vi.fn(),
        };
      }
      startRendering() {
        if (offlineRenderError) {
          return Promise.reject(offlineRenderError);
        }
        const id = ++offlineRenderCount;
        return Promise.resolve({
          id,
          length: this.length,
          sampleRate: this.sampleRate,
        });
      }
    }

    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('OfflineAudioContext', FakeOfflineAudioContext);
    vi.stubGlobal('window', {
      setInterval: (cb: () => void) => {
        intervalCallback = cb;
        return 1;
      },
      clearInterval: () => {
        intervalCallback = null;
      },
      setTimeout: (cb: () => void) => {
        pendingTimeouts.push(cb);
        return pendingTimeouts.length;
      },
      clearTimeout: () => {},
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        rafCallback = cb;
        return 1;
      },
      cancelAnimationFrame: () => {
        rafCallback = null;
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('applies tempo changes on the next beat (D33) early, 100 ms before, 3 ms before, and between subticks', async () => {
    // Case A: 100 ms before beat 1 (60 -> 180 BPM)
    const engine = new MetronomeAudioEngine(
      { ...createDefaultMetronomeConfig(), bpm: 60 },
      { onBeat: vi.fn(), onRunningChange: vi.fn() }
    );
    await engine.start(); // beat 0 at 0.02, beat 1 at 1.02
    advanceClock(0.92); // 100 ms before beat 1 (already queued in 150 ms lookahead!)
    engine.setBpm(180); // beat 1 stays at 1.02, beat 2 must be at 1.02 + 1/3 = 1.3533
    advanceClock(1.5);

    const timesA = activeSources().map((s) => s.startTime!);
    expect(timesA[0]).toBeCloseTo(0.02, 3);
    expect(timesA[1]).toBeCloseTo(1.02, 3);
    expect(timesA[2]).toBeCloseTo(1.02 + 60 / 180, 3);
    engine.destroy();

    // Case B: 3 ms before beat 1 (within 5 ms commit guard) -> sound not duplicated, beat 2 uses new tempo
    sources = [];
    fakeNow = 0;
    const engineB = new MetronomeAudioEngine(
      { ...createDefaultMetronomeConfig(), bpm: 60 },
      { onBeat: vi.fn(), onRunningChange: vi.fn() }
    );
    await engineB.start();
    advanceClock(1.017); // 3 ms before beat 1 at 1.02
    engineB.setBpm(120); // beat 1 stays at 1.02 (single sound), beat 2 at 1.52
    advanceClock(1.6);

    const timesB = activeSources().map((s) => s.startTime!);
    expect(timesB).toHaveLength(3);
    expect(timesB[0]).toBeCloseTo(0.02, 3);
    expect(timesB[1]).toBeCloseTo(1.02, 3);
    expect(timesB[2]).toBeCloseTo(1.52, 3);
    engineB.destroy();

    // Case C: between subticks (60 BPM with 4 subdivisions -> 0.02, 0.27, 0.52, 0.77, beat 1 at 1.02)
    sources = [];
    fakeNow = 0;
    const engineC = new MetronomeAudioEngine(
      { ...createDefaultMetronomeConfig(), bpm: 60, subdivision: '4' },
      { onBeat: vi.fn(), onRunningChange: vi.fn() }
    );
    await engineC.start();
    advanceClock(0.3); // after first subtick (0.27)
    engineC.setBpm(120); // remaining subticks stay at 0.52, 0.77; beat 1 at 1.02; beat 1 subticks at 1.145, 1.27, 1.395; beat 2 at 1.52
    advanceClock(1.55);

    const timesC = activeSources().map((s) => Number(s.startTime!.toFixed(3)));
    expect(timesC.slice(0, 9)).toEqual([0.02, 0.27, 0.52, 0.77, 1.02, 1.145, 1.27, 1.395, 1.52]);
    engineC.destroy();
  });

  it('handles 45 quick tempo steps across several beats with exact final tempo and no repeated or missing beats', async () => {
    const beats: VisualBeatState[] = [];
    const engine = new MetronomeAudioEngine(
      { ...createDefaultMetronomeConfig(), bpm: 120 },
      {
        onBeat: (b) => {
          if (b) beats.push(b);
        },
        onRunningChange: vi.fn(),
      }
    );
    await engine.start();

    let bpm = 120;
    for (let i = 0; i < 45; i += 1) {
      bpm += 1;
      engine.setBpm(bpm);
      advanceClock(fakeNow + 0.03);
    }
    advanceClock(fakeNow + 1.5);

    const played = activeSources();
    // Strictly increasing beat times, no duplicates
    for (let i = 1; i < played.length; i += 1) {
      expect(played[i]!.startTime!).toBeGreaterThan(played[i - 1]!.startTime! + 0.15);
    }
    // Final interval matches 165 BPM (60 / 165 = 0.3636s)
    const lastDt = played[played.length - 1]!.startTime! - played[played.length - 2]!.startTime!;
    expect(Math.abs(lastDt - 60 / 165)).toBeLessThan(0.001);
    expect(beats[beats.length - 1]?.bpm).toBe(165);
    engine.destroy();
  });

  it('handles a setting change after a trainer stop is queued but before it sounds', async () => {
    const config = createDefaultMetronomeConfig();
    config.bpm = 60;
    config.timeSignature = { beats: 2, unit: 4 };
    config.accents = ['accent', 'normal'];
    config.speedTrainer = {
      enabled: true,
      startBpm: 60,
      endBpm: 60,
      stepBpm: 10,
      barsPerStep: 1,
      endBehavior: 'stop',
    };

    const engine = new MetronomeAudioEngine(config, {
      onBeat: vi.fn(),
      onRunningChange: vi.fn(),
    });
    await engine.start(); // beat 0 at 0.02, beat 1 at 1.02, trainer stop queued at 2.02
    advanceClock(1.92); // trainer stop at 2.02 is now inside lookahead!
    expect(engine.isRunning()).toBe(true);

    // Disable speed trainer before the stop sounds at 2.02
    engine.updateOptions({
      speedTrainer: { ...config.speedTrainer, enabled: false },
    });
    advanceClock(2.5);

    expect(engine.isRunning()).toBe(true);
    const times = activeSources().map((s) => s.startTime!);
    expect(times.some((t) => Math.abs(t - 2.02) < 0.002)).toBe(true);
    engine.destroy();
  });

  it('applies each setting at its documented boundary', async () => {
    const config = createDefaultMetronomeConfig();
    config.bpm = 60;
    config.timeSignature = { beats: 4, unit: 4 };
    config.subdivision = '2';
    config.countInBars = 0;

    const engine = new MetronomeAudioEngine(config, {
      onBeat: vi.fn(),
      onRunningChange: vi.fn(),
    });
    await engine.start();
    // Volume changes master gain immediately without rewinding
    engine.setVolume(0.4);
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenCalledWith(0.4, fakeNow, 0.01);

    // Sound change takes effect on next click
    const firstClickBuf = activeSources()[0]?.buffer;
    advanceClock(0.1);
    engine.updateOptions({ clickSound: 'beep' });
    advanceClock(0.6); // subtick at 0.52 uses new clickSound
    const subClickBuf = activeSources()[1]?.buffer;
    expect(subClickBuf).not.toBe(firstClickBuf);

    // Muted bars takes effect on next click
    engine.updateOptions({ mutedBars: { enabled: true, playBars: 1, muteBars: 1 } });
    // Count-in takes effect on next start (does not interrupt bar 1)
    engine.updateOptions({ countInBars: 2 });
    // Time signature takes effect on next bar
    engine.setTimeSignature({ beats: 2, unit: 4 }, 'bottom');
    advanceClock(4.2); // Bar 1 had 4 beats, bar 2 starts at 4.02 in 2/4
    expect(engine.getConfig().timeSignature).toEqual({ beats: 2, unit: 4 });
    engine.destroy();
  });

  it('cancels queued subticks on stop, fades run output to 0 within 10 ms, and restarts cleanly', async () => {
    const engine = new MetronomeAudioEngine(
      { ...createDefaultMetronomeConfig(), bpm: 40, subdivision: '4' },
      { onBeat: vi.fn(), onRunningChange: vi.fn() }
    );
    await engine.start(); // beat 0 at 0.02, subtick at 0.395
    advanceClock(0.3); // subtick at 0.395 is now queued in lookahead
    const queuedBeforeStop = activeSources().filter((s) => s.startTime! > fakeNow);
    expect(queuedBeforeStop.length).toBeGreaterThan(0);

    const runGain = gains[1]!;
    engine.stop();

    // No queued click after `now` remains uncancelled
    const remainingFuture = activeSources().filter((s) => s.startTime! > fakeNow);
    expect(remainingFuture).toHaveLength(0);

    // Output gain ramps to 0 within 10 ms
    const zeroRamp = runGain.gain.ramps.find((r) => r.type === 'linear' && r.value === 0);
    expect(zeroRamp).toBeDefined();
    expect(zeroRamp!.time - fakeNow).toBeLessThanOrEqual(0.01);

    // Flush disconnect timer
    pendingTimeouts.forEach((fn) => fn());
    expect(runGain.disconnected).toBe(true);

    // Immediate restart plays one clean set of clicks
    sources = [];
    await engine.start();
    advanceClock(fakeNow + 0.05);
    expect(activeSources()).toHaveLength(1);
    engine.destroy();
  });

  it('deduplicates concurrent starts during resume, cancels start if stopped during resume, and restarts after destroy', async () => {
    let releaseResume!: () => void;
    resumeGate = new Promise<void>((resolve) => {
      releaseResume = resolve;
    });
    initialCtxState = 'suspended';

    const onRunningChange = vi.fn();
    const engine = new MetronomeAudioEngine(createDefaultMetronomeConfig(), {
      onBeat: vi.fn(),
      onRunningChange,
    });

    const p1 = engine.start();
    const p2 = engine.start();
    releaseResume();
    await Promise.all([p1, p2]);
    expect(onRunningChange).toHaveBeenCalledTimes(1);
    expect(engine.isRunning()).toBe(true);
    engine.stop();

    // Stop during resume cancels start
    let releaseResume2!: () => void;
    resumeGate = new Promise<void>((resolve) => {
      releaseResume2 = resolve;
    });
    engine.destroy();
    initialCtxState = 'suspended';
    const p3 = engine.start();
    engine.stop();
    releaseResume2();
    await p3;
    expect(engine.isRunning()).toBe(false);

    // Works again after destroy()
    resumeGate = null;
    initialCtxState = 'running';
    await engine.start();
    expect(engine.isRunning()).toBe(true);
    engine.destroy();
  });

  it('reuses the same rendered buffer for every click of one sound and plays subticks at playbackRate 1', async () => {
    const engine = new MetronomeAudioEngine(
      {
        ...createDefaultMetronomeConfig(),
        bpm: 120,
        accents: ['normal', 'normal', 'normal', 'normal'],
        subdivision: '2',
      },
      { onBeat: vi.fn(), onRunningChange: vi.fn() }
    );
    await engine.start();
    advanceClock(1.2);

    const played = activeSources();
    expect(played.length).toBeGreaterThanOrEqual(4);
    const firstBuf = played[0]!.buffer;
    for (const src of played) {
      expect(src.buffer).toBe(firstBuf);
      expect(src.playbackRate.value).toBe(1);
    }
    engine.destroy();
  });

  it('applies 60 stepBpm calls in one synchronous task and clamps at 20 and 300', () => {
    const engine = new MetronomeAudioEngine({ ...createDefaultMetronomeConfig(), bpm: 100 });
    for (let i = 0; i < 60; i += 1) {
      engine.stepBpm(1);
    }
    expect(engine.getSnapshot().settings.bpm).toBe(160);

    for (let i = 0; i < 200; i += 1) {
      engine.stepBpm(1);
    }
    expect(engine.getSnapshot().settings.bpm).toBe(300);

    for (let i = 0; i < 400; i += 1) {
      engine.stepBpm(-1);
    }
    expect(engine.getSnapshot().settings.bpm).toBe(20);
  });

  it('preserves settings identity across beats and fires onRunningChange once per change', async () => {
    const stateChanges: Array<{ running: boolean; bpm: number }> = [];
    const engine = new MetronomeAudioEngine(
      { ...createDefaultMetronomeConfig(), bpm: 120 },
      {
        onRunningChange: (running, bpm) => {
          stateChanges.push({ running, bpm });
        },
      }
    );

    const listener = vi.fn();
    const unsub = engine.subscribe(listener);

    await engine.start();
    const settingsBeforeBeats = engine.getSnapshot().settings;
    expect(stateChanges).toEqual([{ running: true, bpm: 120 }]);

    // Advance across multiple beats without changing tempo
    advanceClock(1.6);
    expect(engine.getSnapshot().visualBeat).not.toBeNull();
    expect(engine.getSnapshot().settings).toBe(settingsBeforeBeats);
    expect(stateChanges).toEqual([{ running: true, bpm: 120 }]);

    // Step tempo once -> settings replaced, callback fires once
    engine.stepBpm(5);
    expect(engine.getSnapshot().settings).not.toBe(settingsBeforeBeats);
    expect(engine.getSnapshot().settings.bpm).toBe(125);
    expect(engine.getActiveBpm()).toBe(125);
    expect(stateChanges).toEqual([
      { running: true, bpm: 120 },
      { running: true, bpm: 125 },
    ]);

    // Stopping fires once with running=false
    engine.stop();
    expect(engine.getActiveBpm()).toBeNull();
    expect(stateChanges).toEqual([
      { running: true, bpm: 120 },
      { running: true, bpm: 125 },
      { running: false, bpm: 125 },
    ]);
    expect(listener).toHaveBeenCalled();
    unsub();
    engine.destroy();
  });

  it('stops the engine when a setting changes after a due trainer stop before any tick', async () => {
    const stateChanges: Array<{ running: boolean; bpm: number }> = [];
    const engine = new MetronomeAudioEngine(
      {
        ...createDefaultMetronomeConfig(),
        bpm: 120,
        speedTrainer: {
          enabled: true,
          startBpm: 120,
          endBpm: 120,
          stepBpm: 5,
          barsPerStep: 1,
          endBehavior: 'stop',
        },
      },
      {
        onBeat: vi.fn(),
        onRunningChange: (running, bpm) => {
          stateChanges.push({ running, bpm });
        },
      }
    );

    await engine.start(); // bar 1 beats: 0.02, 0.52, 1.02, 1.52; trainer stop at 2.02
    advanceClock(1.95); // trainer stop at 2.02 is queued in lookahead
    expect(engine.isRunning()).toBe(true);

    // Jump 5 ms past the stop time without running any scheduler tick or rAF frame
    fakeNow = 2.025;
    engine.setBpm(140);

    expect(engine.isRunning()).toBe(false);
    expect(engine.getSnapshot().running).toBe(false);
    expect(engine.getSnapshot().settings.bpm).toBe(140);
    expect(stateChanges).toEqual([
      { running: true, bpm: 120 },
      { running: false, bpm: 120 },
    ]);
    engine.destroy();
  });

  it('flushes due trainer beats before reading BPM in stepBpm and setBpm', async () => {
    const makeTrainerConfig = () => ({
      ...createDefaultMetronomeConfig(),
      bpm: 80,
      timeSignature: { beats: 2, unit: 4 as const },
      accents: ['accent' as const, 'normal' as const],
      speedTrainer: {
        enabled: true,
        startBpm: 80,
        endBpm: 120,
        stepBpm: 5,
        barsPerStep: 1,
        endBehavior: 'hold' as const,
      },
    });

    // Case A: stepBpm(+1) when trainer step 80 -> 85 is due but not yet shown -> 86
    const stateA: Array<{ running: boolean; bpm: number }> = [];
    const engineA = new MetronomeAudioEngine(makeTrainerConfig(), {
      onBeat: vi.fn(),
      onRunningChange: (running, bpm) => stateA.push({ running, bpm }),
    });
    await engineA.start(); // bar 1: 0.02, 0.77 (80 BPM); bar 2 beat 1: 1.52 (85 BPM)
    advanceClock(1.45);
    expect(engineA.getSnapshot().settings.bpm).toBe(80);

    fakeNow = 1.525; // 1.52 beat is due, but not yet flushed
    engineA.stepBpm(1);
    expect(engineA.getSnapshot().settings.bpm).toBe(86);
    expect(engineA.getActiveBpm()).toBe(86);
    expect(stateA[stateA.length - 1]).toEqual({ running: true, bpm: 86 });
    engineA.destroy();

    // Case B: setBpm(80) in the same gap leaves settings, scheduler and timer all at 80
    fakeNow = 0;
    sources = [];
    const stateB: Array<{ running: boolean; bpm: number }> = [];
    const engineB = new MetronomeAudioEngine(makeTrainerConfig(), {
      onBeat: vi.fn(),
      onRunningChange: (running, bpm) => stateB.push({ running, bpm }),
    });
    await engineB.start();
    advanceClock(1.45);
    expect(engineB.getSnapshot().settings.bpm).toBe(80);

    fakeNow = 1.525;
    engineB.setBpm(80);
    expect(engineB.getSnapshot().settings.bpm).toBe(80);
    expect(engineB.getActiveBpm()).toBe(80);
    expect(stateB[stateB.length - 1]).toEqual({ running: true, bpm: 80 });

    // Confirm scheduler plays subsequent beats at 80 BPM (0.75 s spacing)
    advanceClock(3.2);
    const times = activeSources().map((s) => s.startTime!);
    const afterChange = times.filter((t) => t > 1.53);
    expect(afterChange.length).toBeGreaterThanOrEqual(2);
    expect(afterChange[1]! - afterChange[0]!).toBeCloseTo(60 / 80, 3);
    engineB.destroy();
  });

  it('keeps edited accents past the pending time signature beat count when updating other options', async () => {
    const engine = new MetronomeAudioEngine(
      {
        ...createDefaultMetronomeConfig(),
        bpm: 120,
        timeSignature: { beats: 7, unit: 8 },
        accents: ['accent', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal'],
      },
      { onBeat: vi.fn(), onRunningChange: vi.fn() }
    );

    await engine.start();
    advanceClock(0.3);

    // Switch to 4/4 (waits for the next bar)
    engine.setTimeSignature({ beats: 4, unit: 4 }, 'bottom');
    // Silence beat 6 (index 5) while 7/8 is still finishing its bar
    engine.updateOptions({
      accents: ['accent', 'normal', 'normal', 'normal', 'normal', 'silent', 'normal'],
    });
    // Change subdivision before the bar line
    engine.updateOptions({ subdivision: '2' });

    expect(engine.getSnapshot().settings.accents).toHaveLength(7);
    expect(engine.getSnapshot().settings.accents[5]).toBe('silent');
    engine.destroy();
  });

  it('notifies running=false when sample rendering fails on first start and after an earlier start and stop', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // Case A: first start fails
      offlineRenderError = new Error('offline render failed');
      const stateA: Array<{ running: boolean; bpm: number }> = [];
      const engineA = new MetronomeAudioEngine(
        { ...createDefaultMetronomeConfig(), bpm: 120 },
        {
          onBeat: vi.fn(),
          onRunningChange: (running, bpm) => stateA.push({ running, bpm }),
        }
      );

      await engineA.start();
      expect(engineA.isRunning()).toBe(false);
      expect(stateA).toEqual([{ running: false, bpm: 120 }]);
      engineA.destroy();

      // Case B: earlier start and stop succeeded, then a later start fails rendering
      offlineRenderError = null;
      const stateB: Array<{ running: boolean; bpm: number }> = [];
      const engineB = new MetronomeAudioEngine(
        { ...createDefaultMetronomeConfig(), bpm: 110 },
        {
          onBeat: vi.fn(),
          onRunningChange: (running, bpm) => stateB.push({ running, bpm }),
        }
      );

      await engineB.start();
      expect(engineB.isRunning()).toBe(true);
      engineB.stop();
      expect(stateB).toEqual([
        { running: true, bpm: 110 },
        { running: false, bpm: 110 },
      ]);

      // Drop cached samples (e.g. after destroy/context reset) and fail next render
      engineB.destroy();
      offlineRenderError = new Error('offline render failed again');
      await engineB.start();
      expect(engineB.isRunning()).toBe(false);
      expect(stateB).toEqual([
        { running: true, bpm: 110 },
        { running: false, bpm: 110 },
        { running: false, bpm: 110 },
      ]);
      engineB.destroy();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('plays at the shown BPM after stopping when a trainer step was shown early', async () => {
    const config = {
      ...createDefaultMetronomeConfig(),
      bpm: 80,
      timeSignature: { beats: 2, unit: 4 as const },
      accents: ['accent' as const, 'normal' as const],
      speedTrainer: {
        enabled: true,
        startBpm: 80,
        endBpm: 120,
        stepBpm: 5,
        barsPerStep: 1,
        endBehavior: 'hold' as const,
      },
    };
    const engine = new MetronomeAudioEngine(config, {
      onBeat: vi.fn(),
      onRunningChange: vi.fn(),
    });

    await engine.start(); // beat 0 at 0.02, beat 1 at 0.77, beat 2 (85 BPM) at 1.52
    // Advance to 3 ms before the bar line (within 4 ms visual lead) so 85 BPM is shown early
    advanceClock(1.517);
    expect(engine.getSnapshot().settings.bpm).toBe(85);

    // Stop before the bar line, turn trainer off, and restart
    engine.stop();
    expect(engine.getSnapshot().settings.bpm).toBe(85);
    engine.updateOptions({
      speedTrainer: { ...config.speedTrainer, enabled: false },
    });

    sources = [];
    await engine.start();
    expect(engine.getSnapshot().settings.bpm).toBe(85);
    expect(engine.getActiveBpm()).toBe(85);

    advanceClock(fakeNow + 1.6);
    const times = activeSources().map((s) => s.startTime!);
    expect(times.length).toBeGreaterThanOrEqual(2);
    expect(times[1]! - times[0]!).toBeCloseTo(60 / 85, 3);
    engine.destroy();
  });
});
