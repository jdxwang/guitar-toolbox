import {
  clampBpm,
  getEffectiveBeatsPerBar,
  MetronomeScheduler,
  normalizeAccents,
  normalizeBeatUnit,
  normalizeMetronomeConfig,
  type AccentSoundId,
  type BeatAccent,
  type ClickSoundId,
  type MetronomeBeatUnit,
  type MetronomeConfig,
  type ScheduledClick,
} from '../../core/metronome';
import { MAX_TIME_SIGNATURE_BEATS } from '../../core/constants';
import type { TimeSignature } from '../../core/schemas';
import {
  renderMetronomeSamples,
  SUBTICK_GAIN_RATIO,
  type MetronomeSampleBank,
} from './metronomeSamples';

const LOOKAHEAD_SEC = 0.15;
const SCHEDULER_INTERVAL_MS = 25;
const START_LEAD_SEC = 0.02;
const COMMIT_GUARD_SEC = 0.005;
const STOP_FADE_SEC = 0.005;
const VISUAL_LEAD_SEC = 0.004;

export interface VisualBeatState {
  barNumber: number;
  isCountIn: boolean;
  beatIndex: number;
  beatsInBar: number;
  isMutedBar: boolean;
  accent: BeatAccent;
  bpm: number;
  timeSignature: TimeSignature;
  beatUnit: MetronomeBeatUnit;
}

export interface MetronomeSnapshot {
  settings: MetronomeConfig;
  running: boolean;
  visualBeat: VisualBeatState | null;
}

export interface MetronomeEngineCallbacks {
  onBeat?: (beat: VisualBeatState | null) => void;
  onRunningChange?: (running: boolean, activeBpm: number) => void;
}

interface ScheduledAudioClick {
  clickTime: number;
  startTime: number;
  source: AudioBufferSourceNode;
  gainNode: GainNode | null;
}

export class MetronomeAudioEngine {
  private readonly scheduler: MetronomeScheduler;
  private onBeatCallback: ((beat: VisualBeatState | null) => void) | null;
  private onRunningChangeCallback: ((running: boolean, activeBpm: number) => void) | null;

  private settings: MetronomeConfig;
  private running = false;
  private visualBeat: VisualBeatState | null = null;
  private snapshot: MetronomeSnapshot;
  private readonly listeners = new Set<() => void>();

  private lastNotifiedRunning: boolean | null = null;
  private lastNotifiedBpm: number | null = null;

  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private samples: MetronomeSampleBank | null = null;
  private runGain: GainNode | null = null;
  private fadingGains = new Set<{ gain: GainNode; timerId: number | null }>();

  private volume = 0.8;
  private runToken = 0;
  private startPromise: Promise<void> | null = null;
  private schedulerTimer: number | null = null;
  private rafId: number | null = null;

  private scheduledAudio: ScheduledAudioClick[] = [];
  private visualQueue: ScheduledClick[] = [];
  private scheduledStopTime: number | null = null;

  constructor(initialConfig: MetronomeConfig, callbacks?: MetronomeEngineCallbacks) {
    this.settings = normalizeMetronomeConfig(initialConfig);
    this.scheduler = new MetronomeScheduler(this.settings);
    this.onBeatCallback = callbacks?.onBeat ?? null;
    this.onRunningChangeCallback = callbacks?.onRunningChange ?? null;
    this.snapshot = {
      settings: this.settings,
      running: false,
      visualBeat: null,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): MetronomeSnapshot => {
    return this.snapshot;
  };

  setOnRunningChange(cb: ((running: boolean, activeBpm: number) => void) | null): void {
    this.onRunningChangeCallback = cb;
  }

  isRunning(): boolean {
    return this.running;
  }

  getActiveBpm(): number | null {
    return this.running ? this.settings.bpm : null;
  }

  getConfig(): MetronomeConfig {
    return this.settings;
  }

  private emitSnapshot(): void {
    this.snapshot = {
      settings: this.settings,
      running: this.running,
      visualBeat: this.visualBeat,
    };
    for (const listener of this.listeners) {
      listener();
    }
  }

  private notifyRunningState(running: boolean, bpm: number, force = false): void {
    if (!force && running === this.lastNotifiedRunning && (!running || bpm === this.lastNotifiedBpm)) {
      return;
    }
    this.lastNotifiedRunning = running;
    this.lastNotifiedBpm = bpm;
    this.onRunningChangeCallback?.(running, bpm);
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.masterGain && this.audioCtx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.audioCtx.currentTime, 0.01);
    }
  }

  private syncDueState(): void {
    if (!this.running || !this.audioCtx) {
      return;
    }
    const now = this.audioCtx.currentTime;
    if (this.scheduledStopTime !== null && now >= this.scheduledStopTime - 1e-9) {
      this.stop();
      return;
    }
    this.flushDueVisuals(now, 1e-9);
  }

  stepBpm(delta: number): void {
    this.syncDueState();
    this.setBpm(this.settings.bpm + delta);
  }

  setBpm(bpm: number): void {
    this.syncDueState();
    const clamped = clampBpm(bpm);
    const changed = clamped !== this.settings.bpm;
    this.mutateScheduler(() => {
      this.scheduler.setBpm(clamped);
      if (changed) {
        this.settings = { ...this.settings, bpm: clamped };
      }
    });
    if (changed) {
      this.emitSnapshot();
      if (this.running) {
        this.notifyRunningState(true, clamped);
      }
    }
  }

  setTimeSignature(
    ts: TimeSignature,
    beatUnit?: MetronomeBeatUnit,
    accents?: readonly BeatAccent[]
  ): void {
    const nextTs: TimeSignature = {
      beats: Math.max(1, Math.min(MAX_TIME_SIGNATURE_BEATS, Math.round(ts.beats))),
      unit: ts.unit,
    };
    const nextUnit = normalizeBeatUnit(nextTs, beatUnit ?? this.settings.beatUnit);
    const nextBeats = getEffectiveBeatsPerBar(nextTs, nextUnit);
    const nextAccents = normalizeAccents(nextBeats, accents ?? this.settings.accents);

    this.mutateScheduler(() => {
      this.scheduler.setTimeSignature(nextTs, nextUnit, nextAccents);
      this.settings = {
        ...this.settings,
        timeSignature: nextTs,
        beatUnit: nextUnit,
        accents: nextAccents,
      };
    });
    this.emitSnapshot();
  }

  updateOptions(patch: Parameters<MetronomeScheduler['updateOptions']>[0]): void {
    this.mutateScheduler(() => {
      this.scheduler.updateOptions(patch);
      const next: MetronomeConfig = {
        ...this.settings,
        ...patch,
        speedTrainer: patch.speedTrainer
          ? { ...this.settings.speedTrainer, ...patch.speedTrainer }
          : this.settings.speedTrainer,
        mutedBars: patch.mutedBars
          ? { ...this.settings.mutedBars, ...patch.mutedBars }
          : this.settings.mutedBars,
      };
      const normalized = normalizeMetronomeConfig(next);
      // Preserve accents past the current beat count (e.g. while a signature change waits)
      this.settings = {
        ...normalized,
        accents: patch.accents ? [...patch.accents] : this.settings.accents,
      };
    });
    this.emitSnapshot();
  }

  applyConfig(config: MetronomeConfig): void {
    const normalized = normalizeMetronomeConfig(config);
    let effectiveBpm = normalized.bpm;
    this.mutateScheduler(() => {
      this.scheduler.applyConfig(normalized);
      effectiveBpm =
        this.running && normalized.speedTrainer.enabled
          ? clampBpm(normalized.speedTrainer.startBpm)
          : normalized.bpm;
      this.settings =
        effectiveBpm === normalized.bpm ? normalized : { ...normalized, bpm: effectiveBpm };
    });
    this.emitSnapshot();
    if (this.running) {
      this.notifyRunningState(true, effectiveBpm);
    }
  }

  private mutateScheduler(applyChange: () => void): void {
    if (!this.running || !this.audioCtx) {
      applyChange();
      return;
    }

    const now = this.audioCtx.currentTime;
    if (this.scheduledStopTime !== null && now >= this.scheduledStopTime - 1e-9) {
      this.stop();
      applyChange();
      return;
    }
    // 1. Show any beats already due so an old beat can't later overwrite a new tempo.
    this.flushDueVisuals(now, 1e-9);
    // 2. Rewind the scheduler to `now`.
    this.scheduler.rewindTo(now);
    // 3. Cancel queued clicks and beat lights later than `now`, and clear any queued trainer stop.
    this.cancelQueuedAfter(now, true);
    // 4. Apply the change to the scheduler.
    applyChange();
    // 5. Queue again up to the lookahead.
    this.tickScheduler(now);
  }

  private cancelQueuedAfter(now: number, keepCommittedGuard: boolean): void {
    this.visualQueue = this.visualQueue.filter((click) => click.time <= now + 1e-9);
    this.scheduledStopTime = null;

    const cutoff = keepCommittedGuard ? now + COMMIT_GUARD_SEC : now;
    const remaining: ScheduledAudioClick[] = [];
    for (const entry of this.scheduledAudio) {
      if (entry.clickTime > cutoff + 1e-9) {
        try {
          entry.source.stop();
        } catch {
          // Ignore if already stopped
        }
        try {
          entry.source.disconnect();
        } catch {
          // Ignore disconnect errors
        }
        if (entry.gainNode) {
          try {
            entry.gainNode.disconnect();
          } catch {
            // Ignore disconnect errors
          }
        }
      } else {
        remaining.push(entry);
      }
    }
    this.scheduledAudio = remaining;
  }

  private ensureAudioContext(): AudioContext {
    if (!this.audioCtx) {
      this.audioCtx = new AudioContext();
      this.masterGain = this.audioCtx.createGain();
      this.masterGain.gain.value = this.volume;
      this.masterGain.connect(this.audioCtx.destination);
      this.samples = null;
    }
    return this.audioCtx;
  }

  start(): Promise<void> {
    if (this.running) return Promise.resolve();
    if (this.startPromise) return this.startPromise;

    const token = ++this.runToken;
    const promise = (async () => {
      const ctx = this.ensureAudioContext();
      if (ctx.state === 'suspended') {
        try {
          await ctx.resume();
        } catch {
          // Ignore resume errors in headless/no-audio test environments
        }
      }
      if (token !== this.runToken || this.audioCtx !== ctx) return;

      if (!this.samples) {
        try {
          const rendered = await renderMetronomeSamples(ctx.sampleRate);
          if (token !== this.runToken || this.audioCtx !== ctx) return;
          this.samples = rendered;
        } catch (err) {
          console.error('Failed to render metronome samples:', err);
          if (token === this.runToken && this.audioCtx === ctx) {
            this.notifyRunningState(false, this.settings.bpm, true);
          }
          return;
        }
      }

      if (token !== this.runToken || this.audioCtx !== ctx || !this.masterGain) return;

      const runGain = ctx.createGain();
      runGain.gain.value = 1;
      runGain.connect(this.masterGain);
      this.runGain = runGain;

      this.scheduledAudio = [];
      this.visualQueue = [];
      this.scheduledStopTime = null;
      this.visualBeat = null;
      this.running = true;

      const now = ctx.currentTime;
      const startTime = now + START_LEAD_SEC;
      this.scheduler.start(startTime);
      const activeBpm = this.scheduler.getActiveBpm();
      if (this.settings.bpm !== activeBpm) {
        this.settings = { ...this.settings, bpm: activeBpm };
      }
      this.emitSnapshot();
      this.notifyRunningState(true, activeBpm);

      // Schedule initial lookahead window immediately
      this.tickScheduler(now);

      this.schedulerTimer = window.setInterval(() => {
        this.tickScheduler();
      }, SCHEDULER_INTERVAL_MS);

      this.startVisualLoop();
    })().finally(() => {
      if (this.startPromise === promise) {
        this.startPromise = null;
      }
    });

    this.startPromise = promise;
    return promise;
  }

  stop(): void {
    this.runToken += 1;
    this.startPromise = null;

    if (!this.running && this.schedulerTimer === null && this.rafId === null) {
      return;
    }

    const ctx = this.audioCtx;
    if (ctx && this.running) {
      const now = ctx.currentTime;
      // 1-3: flush due visuals, rewind scheduler, cancel queued clicks & trainer stop
      this.flushDueVisuals(now, 1e-9);
      this.scheduler.rewindTo(now);
      this.cancelQueuedAfter(now, false);

      const fadingGain = this.runGain;
      this.runGain = null;
      if (fadingGain) {
        try {
          fadingGain.gain.cancelScheduledValues(now);
          fadingGain.gain.setValueAtTime(fadingGain.gain.value, now);
          fadingGain.gain.linearRampToValueAtTime(0, now + STOP_FADE_SEC);
        } catch {
          // Ignore automation errors
        }

        for (const entry of this.scheduledAudio) {
          try {
            entry.source.stop(now + STOP_FADE_SEC);
          } catch {
            // Ignore if already stopped
          }
        }

        const record: { gain: GainNode; timerId: number | null } = {
          gain: fadingGain,
          timerId: null,
        };
        this.fadingGains.add(record);
        const disconnect = () => {
          record.timerId = null;
          this.fadingGains.delete(record);
          try {
            fadingGain.disconnect();
          } catch {
            // Ignore disconnect errors
          }
        };
        if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
          record.timerId = window.setTimeout(disconnect, 20);
        } else {
          disconnect();
        }
      }
    }

    this.running = false;
    this.visualBeat = null;
    this.scheduledStopTime = null;
    this.scheduledAudio = [];
    this.visualQueue = [];
    this.scheduler.stop();
    this.scheduler.setBpm(this.settings.bpm);

    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.onBeatCallback?.(null);
    this.emitSnapshot();
    this.notifyRunningState(false, this.settings.bpm);
  }

  destroy(): void {
    this.stop();
    for (const record of this.fadingGains) {
      if (
        record.timerId !== null &&
        typeof window !== 'undefined' &&
        typeof window.clearTimeout === 'function'
      ) {
        window.clearTimeout(record.timerId);
      }
      try {
        record.gain.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.fadingGains.clear();
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
      this.masterGain = null;
      this.samples = null;
      this.runGain = null;
    }
  }

  private tickScheduler(explicitNow?: number): void {
    if (!this.running || !this.audioCtx) return;

    const now = explicitNow ?? this.audioCtx.currentTime;
    this.scheduler.pruneHistory(now);
    this.pruneFinishedAudio(now);

    if (this.scheduledStopTime !== null) {
      if (now >= this.scheduledStopTime - 1e-9) {
        this.stop();
      }
      return;
    }

    const horizon = now + LOOKAHEAD_SEC;
    const result = this.scheduler.advanceUntil(horizon);
    const config = this.scheduler.getConfig();

    for (const click of result.clicks) {
      if (click.audible) {
        this.scheduleClickAudio(click, config.clickSound, config.accentSound);
      }
      if (!click.isSubdivision) {
        this.visualQueue.push(click);
      }
    }

    if (result.stopped) {
      this.scheduledStopTime = result.stopTime ?? now;
      if (now >= this.scheduledStopTime - 1e-9) {
        this.stop();
      }
    }
  }

  private pruneFinishedAudio(now: number): void {
    this.scheduledAudio = this.scheduledAudio.filter(
      (entry) => entry.startTime + 0.15 >= now
    );
  }

  private flushDueVisuals(now: number, leadSec: number): void {
    let latestDue: ScheduledClick | null = null;
    while (this.visualQueue.length > 0) {
      const head = this.visualQueue[0];
      if (!head || head.time > now + leadSec) {
        break;
      }
      latestDue = this.visualQueue.shift() ?? null;
    }

    if (latestDue) {
      const bpmChanged = latestDue.bpm !== this.settings.bpm;
      if (bpmChanged) {
        this.settings = { ...this.settings, bpm: latestDue.bpm };
      }
      const nextVisual: VisualBeatState = {
        barNumber: latestDue.barNumber,
        isCountIn: latestDue.isCountIn,
        beatIndex: latestDue.beatIndex,
        beatsInBar: latestDue.beatsInBar,
        isMutedBar: latestDue.isMutedBar,
        accent: latestDue.accent,
        bpm: latestDue.bpm,
        timeSignature: latestDue.timeSignature,
        beatUnit: latestDue.beatUnit,
      };
      this.visualBeat = nextVisual;
      this.onBeatCallback?.(nextVisual);
      this.emitSnapshot();
      if (bpmChanged) {
        this.notifyRunningState(true, latestDue.bpm);
      }
    }
  }

  private startVisualLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
    }
    const step = () => {
      if (!this.running || !this.audioCtx) {
        this.rafId = null;
        return;
      }
      const now = this.audioCtx.currentTime;
      this.flushDueVisuals(now, VISUAL_LEAD_SEC);

      if (this.scheduledStopTime !== null && now >= this.scheduledStopTime - 1e-9) {
        this.stop();
        return;
      }

      this.rafId = window.requestAnimationFrame(step);
    };
    this.rafId = window.requestAnimationFrame(step);
  }

  private scheduleClickAudio(
    click: ScheduledClick,
    clickSound: ClickSoundId,
    accentSound: AccentSoundId
  ): void {
    const ctx = this.audioCtx;
    const dest = this.runGain;
    const samples = this.samples;
    if (!ctx || !dest || !samples) return;

    // Don't double-play a click that was within the 5 ms commit guard during a rewind
    const alreadyCommitted = this.scheduledAudio.some(
      (entry) => Math.abs(entry.clickTime - click.time) <= 1e-6
    );
    if (alreadyCommitted) return;

    const rawTime = Math.max(ctx.currentTime, click.time);
    const alignedTime = Math.round(rawTime * ctx.sampleRate) / ctx.sampleRate;
    const isSub = click.isSubdivision;
    const isAccent = !isSub && click.accent === 'accent';

    const buffer = isAccent ? samples.accents[accentSound] : samples.clicks[clickSound];
    const src = ctx.createBufferSource();
    src.buffer = buffer;

    let gainNode: GainNode | null = null;
    if (isSub) {
      gainNode = ctx.createGain();
      gainNode.gain.value = SUBTICK_GAIN_RATIO;
      src.connect(gainNode);
      gainNode.connect(dest);
    } else {
      src.connect(dest);
    }

    const entry: ScheduledAudioClick = {
      clickTime: click.time,
      startTime: alignedTime,
      source: src,
      gainNode,
    };
    this.scheduledAudio.push(entry);
    src.onended = () => {
      const idx = this.scheduledAudio.indexOf(entry);
      if (idx !== -1) {
        this.scheduledAudio.splice(idx, 1);
      }
      try {
        src.disconnect();
      } catch {
        // Ignore
      }
      if (gainNode) {
        try {
          gainNode.disconnect();
        } catch {
          // Ignore
        }
      }
    };
    src.start(alignedTime);
  }
}
