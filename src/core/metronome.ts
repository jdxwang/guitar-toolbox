import { MAX_BPM, MAX_TIME_SIGNATURE_BEATS, MIN_BPM } from './constants';
import type { TimeSignature } from './schemas';

export { MAX_BPM, MIN_BPM };
export const DEFAULT_BPM = 120;
export const MIN_COUNT_IN_BARS = 0;
export const MAX_COUNT_IN_BARS = 4;
export const TAP_TEMPO_RESET_MS = 2000;

export type BeatAccent = 'accent' | 'normal' | 'silent';
export type MetronomeBeatUnit = 'bottom' | 'dotted-quarter';
export type MetronomeSubdivision = 'none' | '2' | '3' | '4' | 'swing';
export type ClickSoundId = 'woodblock' | 'click' | 'beep';
export type AccentSoundId = 'high-woodblock' | 'bell' | 'rim' | 'high-beep';
export type SpeedTrainerEndBehavior = 'hold' | 'stop';

export interface SpeedTrainerConfig {
  enabled: boolean;
  startBpm: number;
  endBpm: number;
  stepBpm: number;
  barsPerStep: number;
  endBehavior: SpeedTrainerEndBehavior;
}

export interface MutedBarsConfig {
  enabled: boolean;
  playBars: number;
  muteBars: number;
}

export interface MetronomeConfig {
  bpm: number;
  timeSignature: TimeSignature;
  beatUnit: MetronomeBeatUnit;
  accents: BeatAccent[];
  subdivision: MetronomeSubdivision;
  countInBars: number;
  speedTrainer: SpeedTrainerConfig;
  mutedBars: MutedBarsConfig;
  clickSound: ClickSoundId;
  accentSound: AccentSoundId;
}

export interface ScheduledClick {
  time: number;
  barNumber: number;
  isCountIn: boolean;
  beatIndex: number;
  beatsInBar: number;
  subdivisionIndex: number;
  isSubdivision: boolean;
  accent: BeatAccent;
  audible: boolean;
  isMutedBar: boolean;
  bpm: number;
  timeSignature: TimeSignature;
  beatUnit: MetronomeBeatUnit;
}

export interface AdvanceResult {
  clicks: ScheduledClick[];
  stopped: boolean;
  stopTime: number | null;
}

export function clampBpm(bpm: number): number {
  if (!Number.isFinite(bpm)) return DEFAULT_BPM;
  return Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(bpm)));
}

export function parseOptionalBpm(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n)) return null;
  return clampBpm(n);
}

export function clampCountInBars(bars: number): number {
  if (!Number.isFinite(bars)) return 0;
  return Math.max(MIN_COUNT_IN_BARS, Math.min(MAX_COUNT_IN_BARS, Math.round(bars)));
}

export function supportsDottedQuarter(ts: TimeSignature): boolean {
  return ts.unit === 8 && (ts.beats === 6 || ts.beats === 9 || ts.beats === 12);
}

export function normalizeBeatUnit(
  ts: TimeSignature,
  beatUnit: MetronomeBeatUnit
): MetronomeBeatUnit {
  return beatUnit === 'dotted-quarter' && supportsDottedQuarter(ts) ? 'dotted-quarter' : 'bottom';
}

export function getEffectiveBeatsPerBar(
  ts: TimeSignature,
  beatUnit: MetronomeBeatUnit
): number {
  return normalizeBeatUnit(ts, beatUnit) === 'dotted-quarter' ? ts.beats / 3 : ts.beats;
}

export function defaultAccentsForBeats(beatsCount: number): BeatAccent[] {
  const count = Math.max(1, Math.min(MAX_TIME_SIGNATURE_BEATS, Math.round(beatsCount)));
  return Array.from({ length: count }, (_, idx) => (idx === 0 ? 'accent' : 'normal'));
}

export function normalizeAccents(
  beatsCount: number,
  accents?: readonly BeatAccent[]
): BeatAccent[] {
  const count = Math.max(1, Math.min(MAX_TIME_SIGNATURE_BEATS, Math.round(beatsCount)));
  if (!accents || accents.length === 0) {
    return defaultAccentsForBeats(count);
  }
  const result: BeatAccent[] = [];
  for (let i = 0; i < count; i += 1) {
    const existing = accents[i];
    if (existing === 'accent' || existing === 'normal' || existing === 'silent') {
      result.push(existing);
    } else {
      result.push(i === 0 ? 'accent' : 'normal');
    }
  }
  return result;
}

export function cycleBeatAccent(accent: BeatAccent): BeatAccent {
  if (accent === 'silent') return 'normal';
  if (accent === 'normal') return 'accent';
  return 'silent';
}

export function getSubdivisionOffsets(subdivision: MetronomeSubdivision): readonly number[] {
  switch (subdivision) {
    case 'none':
      return [0];
    case '2':
      return [0, 0.5];
    case '3':
      return [0, 1 / 3, 2 / 3];
    case '4':
      return [0, 0.25, 0.5, 0.75];
    case 'swing':
      return [0, 2 / 3];
  }
}

export function isBarMuted(mainBarIndex0: number, mutedBars: MutedBarsConfig): boolean {
  if (!mutedBars.enabled) return false;
  const playBars = Math.max(1, Math.round(mutedBars.playBars));
  const muteBars = Math.max(1, Math.round(mutedBars.muteBars));
  const cycle = playBars + muteBars;
  return mainBarIndex0 % cycle >= playBars;
}

export function getBeatsPerRow(count: number): number {
  const n = Math.max(1, Math.round(count));
  if (n <= 9) return n;
  if (n % 5 === 0) return 5;
  if (n % 3 === 0) return 6;
  if (n % 7 === 0) return 7;
  return 8;
}

export function switchOnSpeedTrainer(
  trainer: SpeedTrainerConfig,
  currentBpm: number
): SpeedTrainerConfig {
  const startBpm = clampBpm(currentBpm);
  const endBpm = trainer.endBpm > startBpm ? clampBpm(trainer.endBpm) : clampBpm(startBpm + 20);
  return {
    ...trainer,
    enabled: true,
    startBpm,
    endBpm,
  };
}

export function createDefaultMetronomeConfig(): MetronomeConfig {
  return {
    bpm: DEFAULT_BPM,
    timeSignature: { beats: 4, unit: 4 },
    beatUnit: 'bottom',
    accents: defaultAccentsForBeats(4),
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
    mutedBars: {
      enabled: false,
      playBars: 2,
      muteBars: 1,
    },
    clickSound: 'woodblock',
    accentSound: 'high-woodblock',
  };
}

export function normalizeMetronomeConfig(raw: MetronomeConfig): MetronomeConfig {
  const ts: TimeSignature = {
    beats: Math.max(1, Math.min(MAX_TIME_SIGNATURE_BEATS, Math.round(raw.timeSignature.beats))),
    unit: raw.timeSignature.unit,
  };
  const beatUnit = normalizeBeatUnit(ts, raw.beatUnit);
  const beatsInBar = getEffectiveBeatsPerBar(ts, beatUnit);
  return {
    bpm: clampBpm(raw.bpm),
    timeSignature: ts,
    beatUnit,
    accents: normalizeAccents(beatsInBar, raw.accents),
    subdivision: raw.subdivision,
    countInBars: clampCountInBars(raw.countInBars),
    speedTrainer: {
      enabled: Boolean(raw.speedTrainer.enabled),
      startBpm: clampBpm(raw.speedTrainer.startBpm),
      endBpm: clampBpm(raw.speedTrainer.endBpm),
      stepBpm: Math.max(1, Math.min(50, Math.round(raw.speedTrainer.stepBpm))),
      barsPerStep: Math.max(1, Math.min(64, Math.round(raw.speedTrainer.barsPerStep))),
      endBehavior: raw.speedTrainer.endBehavior === 'stop' ? 'stop' : 'hold',
    },
    mutedBars: {
      enabled: Boolean(raw.mutedBars.enabled),
      playBars: Math.max(1, Math.min(32, Math.round(raw.mutedBars.playBars))),
      muteBars: Math.max(1, Math.min(32, Math.round(raw.mutedBars.muteBars))),
    },
    clickSound: raw.clickSound,
    accentSound: raw.accentSound,
  };
}

export function resolveSongInitialMetronome(
  song: { targetBpm?: number | null; timeSignature?: TimeSignature | null },
  lastPractisedBpm?: number | null
): { bpm?: number; timeSignature?: TimeSignature } {
  const result: { bpm?: number; timeSignature?: TimeSignature } = {};
  if (typeof lastPractisedBpm === 'number' && Number.isFinite(lastPractisedBpm)) {
    result.bpm = clampBpm(lastPractisedBpm);
  } else if (typeof song.targetBpm === 'number' && Number.isFinite(song.targetBpm)) {
    result.bpm = clampBpm(song.targetBpm);
  }
  if (song.timeSignature) {
    result.timeSignature = {
      beats: song.timeSignature.beats,
      unit: song.timeSignature.unit,
    };
  }
  return result;
}

interface PendingSignatureChange {
  timeSignature: TimeSignature;
  beatUnit: MetronomeBeatUnit;
  accents: BeatAccent[];
}

interface CurrentBeatState {
  epochStartTime: number;
  epochBpm: number;
  beatEpochIndex: number;
  barNumber: number;
  mainBarIndex: number;
  isCountIn: boolean;
  beatIndex: number;
  beatsInBar: number;
  timeSignature: TimeSignature;
  beatUnit: MetronomeBeatUnit;
  lastOffset: number;
}

interface SchedulerSnapshot {
  time: number;
  config: MetronomeConfig;
  running: boolean;
  epochStartTime: number;
  epochBpm: number;
  beatsSinceEpoch: number;
  countInRemainingBars: number;
  mainBarIndex: number;
  beatInBar: number;
  trainerBarsInStep: number;
  pendingTrainerTransition: boolean;
  pendingBpm: number | null;
  pendingSignature: PendingSignatureChange | null;
  currentBeat: CurrentBeatState | null;
}

function cloneMetronomeConfig(config: MetronomeConfig): MetronomeConfig {
  return {
    ...config,
    timeSignature: { ...config.timeSignature },
    accents: [...config.accents],
    speedTrainer: { ...config.speedTrainer },
    mutedBars: { ...config.mutedBars },
  };
}

function clonePendingSignature(
  pending: PendingSignatureChange | null
): PendingSignatureChange | null {
  if (!pending) return null;
  return {
    timeSignature: { ...pending.timeSignature },
    beatUnit: pending.beatUnit,
    accents: [...pending.accents],
  };
}

function cloneCurrentBeat(beat: CurrentBeatState | null): CurrentBeatState | null {
  if (!beat) return null;
  return {
    ...beat,
    timeSignature: { ...beat.timeSignature },
  };
}

/**
 * Deterministic, drift-free metronome click scheduler.
 *
 * Every beat time is computed directly from an epoch anchor:
 *   beatTime = epochStartTime + (beatsSinceEpoch * 60) / epochBpm
 * so floating-point rounding never accumulates across thousands of beats.
 *
 * Tempo changes take effect on the next beat; time-signature changes take
 * effect on the next bar.
 */
export class MetronomeScheduler {
  private config: MetronomeConfig;
  private running = false;

  private epochStartTime = 0;
  private epochBpm = DEFAULT_BPM;
  private beatsSinceEpoch = 0;

  private countInRemainingBars = 0;
  private mainBarIndex = 0;
  private beatInBar = 0;

  private trainerBarsInStep = 0;
  private pendingTrainerTransition = false;

  private pendingBpm: number | null = null;
  private pendingSignature: PendingSignatureChange | null = null;
  private currentBeat: CurrentBeatState | null = null;
  private history: SchedulerSnapshot[] = [];

  constructor(initialConfig?: MetronomeConfig) {
    this.config = normalizeMetronomeConfig(initialConfig ?? createDefaultMetronomeConfig());
  }

  isRunning(): boolean {
    return this.running;
  }

  getConfig(): MetronomeConfig {
    return cloneMetronomeConfig(this.config);
  }

  getActiveBpm(): number {
    return this.running ? this.epochBpm : this.config.bpm;
  }

  start(startTime: number): void {
    const startBpm = this.config.speedTrainer.enabled
      ? clampBpm(this.config.speedTrainer.startBpm)
      : clampBpm(this.config.bpm);

    this.config = { ...this.config, bpm: startBpm };
    this.running = true;
    this.epochStartTime = startTime;
    this.epochBpm = startBpm;
    this.beatsSinceEpoch = 0;

    this.countInRemainingBars = this.config.countInBars;
    this.mainBarIndex = 0;
    this.beatInBar = 0;

    this.trainerBarsInStep = 0;
    this.pendingTrainerTransition = false;

    this.pendingBpm = null;
    this.pendingSignature = null;
    this.currentBeat = null;
    this.history = [];
  }

  private pushHistory(eventTime: number): void {
    this.history.push({
      time: eventTime,
      config: cloneMetronomeConfig(this.config),
      running: this.running,
      epochStartTime: this.epochStartTime,
      epochBpm: this.epochBpm,
      beatsSinceEpoch: this.beatsSinceEpoch,
      countInRemainingBars: this.countInRemainingBars,
      mainBarIndex: this.mainBarIndex,
      beatInBar: this.beatInBar,
      trainerBarsInStep: this.trainerBarsInStep,
      pendingTrainerTransition: this.pendingTrainerTransition,
      pendingBpm: this.pendingBpm,
      pendingSignature: clonePendingSignature(this.pendingSignature),
      currentBeat: cloneCurrentBeat(this.currentBeat),
    });
  }

  /**
   * Restores the scheduler to the state immediately before the first emitted click
   * or trainer stop later than `time`, and drops history that has already sounded.
   */
  rewindTo(time: number): void {
    const idx = this.history.findIndex((entry) => entry.time > time + 1e-9);
    if (idx !== -1) {
      const snap = this.history[idx]!;
      this.config = cloneMetronomeConfig(snap.config);
      this.running = snap.running;
      this.epochStartTime = snap.epochStartTime;
      this.epochBpm = snap.epochBpm;
      this.beatsSinceEpoch = snap.beatsSinceEpoch;
      this.countInRemainingBars = snap.countInRemainingBars;
      this.mainBarIndex = snap.mainBarIndex;
      this.beatInBar = snap.beatInBar;
      this.trainerBarsInStep = snap.trainerBarsInStep;
      this.pendingTrainerTransition = snap.pendingTrainerTransition;
      this.pendingBpm = snap.pendingBpm;
      this.pendingSignature = clonePendingSignature(snap.pendingSignature);
      this.currentBeat = cloneCurrentBeat(snap.currentBeat);
    }
    this.history = [];
  }

  /**
   * Drops history entries at or before `time` that have already sounded.
   */
  pruneHistory(time: number): void {
    const idx = this.history.findIndex((entry) => entry.time > time + 1e-9);
    if (idx === -1) {
      this.history = [];
    } else if (idx > 0) {
      this.history = this.history.slice(idx);
    }
  }

  private commitPendingChanges(): void {
    if (this.pendingBpm !== null) {
      this.config = { ...this.config, bpm: this.pendingBpm };
      this.pendingBpm = null;
    }
    if (this.pendingSignature) {
      this.config = {
        ...this.config,
        timeSignature: this.pendingSignature.timeSignature,
        beatUnit: this.pendingSignature.beatUnit,
        accents: this.pendingSignature.accents,
      };
      this.pendingSignature = null;
    }
  }

  stop(): void {
    this.running = false;
    this.commitPendingChanges();
    this.pendingTrainerTransition = false;
    this.currentBeat = null;
    this.history = [];
  }

  /**
   * Changes tempo. When running, takes effect from the next scheduled beat.
   */
  setBpm(bpm: number): void {
    const clamped = clampBpm(bpm);
    if (this.running) {
      this.pendingBpm = clamped;
    } else {
      this.pendingBpm = null;
      this.config = { ...this.config, bpm: clamped };
    }
  }

  /**
   * Changes time signature and/or beat unit. When running, takes effect from the next bar.
   */
  setTimeSignature(
    timeSignature: TimeSignature,
    beatUnit?: MetronomeBeatUnit,
    accents?: readonly BeatAccent[]
  ): void {
    const ts: TimeSignature = {
      beats: Math.max(1, Math.min(MAX_TIME_SIGNATURE_BEATS, Math.round(timeSignature.beats))),
      unit: timeSignature.unit,
    };
    const nextBeatUnit = normalizeBeatUnit(ts, beatUnit ?? this.config.beatUnit);
    const nextBeats = getEffectiveBeatsPerBar(ts, nextBeatUnit);
    const nextAccents = normalizeAccents(nextBeats, accents ?? this.config.accents);

    if (this.running) {
      this.pendingSignature = {
        timeSignature: ts,
        beatUnit: nextBeatUnit,
        accents: nextAccents,
      };
    } else {
      this.pendingSignature = null;
      this.config = {
        ...this.config,
        timeSignature: ts,
        beatUnit: nextBeatUnit,
        accents: nextAccents,
      };
    }
  }

  /**
   * Updates non-structural settings (accents, subdivision, count-in, speed trainer,
   * muted bars, sounds) immediately for upcoming beats.
   */
  updateOptions(
    patch: Partial<
      Pick<
        MetronomeConfig,
        'accents' | 'subdivision' | 'countInBars' | 'speedTrainer' | 'mutedBars' | 'clickSound' | 'accentSound'
      >
    >
  ): void {
    const wasTrainerEnabled = this.config.speedTrainer.enabled;
    const next: MetronomeConfig = {
      ...this.config,
      ...patch,
      speedTrainer: patch.speedTrainer
        ? { ...this.config.speedTrainer, ...patch.speedTrainer }
        : this.config.speedTrainer,
      mutedBars: patch.mutedBars
        ? { ...this.config.mutedBars, ...patch.mutedBars }
        : this.config.mutedBars,
    };
    const normalized = normalizeMetronomeConfig(next);
    this.config = normalized;
    if (!wasTrainerEnabled && normalized.speedTrainer.enabled) {
      this.pendingTrainerTransition = false;
      const midMainBar =
        this.running && this.countInRemainingBars === 0 && this.beatInBar > 0;
      this.trainerBarsInStep = midMainBar ? -1 : 0;
    }
    if (patch.accents && this.pendingSignature) {
      const pendingBeats = getEffectiveBeatsPerBar(
        this.pendingSignature.timeSignature,
        this.pendingSignature.beatUnit
      );
      this.pendingSignature = {
        ...this.pendingSignature,
        accents: normalizeAccents(pendingBeats, patch.accents),
      };
    }
  }

  /**
   * Loads a full config (for example, from a preset).
   * If running, tempo applies on the next beat and signature on the next bar.
   * When speed trainer is enabled, begins from its start tempo and resets the bar counter.
   */
  applyConfig(nextConfig: MetronomeConfig): void {
    const normalized = normalizeMetronomeConfig(nextConfig);
    if (!this.running) {
      this.pendingBpm = null;
      this.pendingSignature = null;
      this.config = normalized;
      return;
    }
    const targetBpm = normalized.speedTrainer.enabled
      ? clampBpm(normalized.speedTrainer.startBpm)
      : normalized.bpm;
    this.setBpm(targetBpm);
    this.setTimeSignature(normalized.timeSignature, normalized.beatUnit, normalized.accents);
    this.updateOptions({
      subdivision: normalized.subdivision,
      countInBars: normalized.countInBars,
      speedTrainer: normalized.speedTrainer,
      mutedBars: normalized.mutedBars,
      clickSound: normalized.clickSound,
      accentSound: normalized.accentSound,
    });
    if (normalized.speedTrainer.enabled) {
      this.pendingTrainerTransition = false;
      const midMainBar = this.countInRemainingBars === 0 && this.beatInBar > 0;
      this.trainerBarsInStep = midMainBar ? -1 : 0;
    }
  }

  private getNextBeatTime(): number {
    return this.epochStartTime + (this.beatsSinceEpoch * 60) / this.epochBpm;
  }

  private rebaseEpoch(beatTime: number, newBpm: number): void {
    this.epochStartTime = beatTime;
    this.epochBpm = newBpm;
    this.beatsSinceEpoch = 0;
    this.config = { ...this.config, bpm: newBpm };
  }

  /**
   * Schedules every click whose time is <= horizonTime, one click at a time.
   */
  advanceUntil(horizonTime: number): AdvanceResult {
    const clicks: ScheduledClick[] = [];
    if (!this.running) {
      return { clicks, stopped: false, stopTime: null };
    }

    while (this.running) {
      // Emit any remaining subdivision click in the current beat up to horizonTime
      if (this.currentBeat) {
        const offsets = getSubdivisionOffsets(this.config.subdivision);
        let nextSubIndex = -1;
        for (let s = 0; s < offsets.length; s += 1) {
          if ((offsets[s] ?? 0) > this.currentBeat.lastOffset + 1e-9) {
            nextSubIndex = s;
            break;
          }
        }
        if (nextSubIndex !== -1) {
          const offset = offsets[nextSubIndex]!;
          const clickTime =
            this.currentBeat.epochStartTime +
            ((this.currentBeat.beatEpochIndex + offset) * 60) / this.currentBeat.epochBpm;
          if (clickTime > horizonTime + 1e-9) {
            break;
          }
          this.pushHistory(clickTime);
          const isMutedBar =
            !this.currentBeat.isCountIn &&
            isBarMuted(this.currentBeat.mainBarIndex, this.config.mutedBars);
          const accent: BeatAccent =
            this.config.accents[this.currentBeat.beatIndex] ?? 'normal';
          this.currentBeat = { ...this.currentBeat, lastOffset: offset };
          clicks.push({
            time: clickTime,
            barNumber: this.currentBeat.barNumber,
            isCountIn: this.currentBeat.isCountIn,
            beatIndex: this.currentBeat.beatIndex,
            beatsInBar: this.currentBeat.beatsInBar,
            subdivisionIndex: nextSubIndex,
            isSubdivision: true,
            accent,
            audible: !isMutedBar && accent !== 'silent',
            isMutedBar,
            bpm: this.currentBeat.epochBpm,
            timeSignature: { ...this.currentBeat.timeSignature },
            beatUnit: this.currentBeat.beatUnit,
          });
          continue;
        }
      }

      const beatTime = this.getNextBeatTime();
      if (beatTime > horizonTime + 1e-9) {
        break;
      }

      this.pushHistory(beatTime);

      // Bar-boundary transitions (signature change & speed trainer step/stop)
      if (this.beatInBar === 0 && this.currentBeat !== null) {
        if (this.pendingTrainerTransition) {
          this.pendingTrainerTransition = false;
          const trainer = this.config.speedTrainer;
          if (trainer.enabled) {
            const currentBpm = this.epochBpm;
            const targetBpm = clampBpm(trainer.endBpm);
            if (currentBpm === targetBpm) {
              if (trainer.endBehavior === 'stop') {
                this.running = false;
                this.currentBeat = null;
                this.commitPendingChanges();
                return { clicks, stopped: true, stopTime: beatTime };
              }
              // 'hold': stay at targetBpm
            } else {
              const direction = targetBpm > currentBpm ? 1 : -1;
              const stepped = currentBpm + direction * trainer.stepBpm;
              const nextBpm =
                direction > 0 ? Math.min(targetBpm, stepped) : Math.max(targetBpm, stepped);
              this.rebaseEpoch(beatTime, clampBpm(nextBpm));
            }
          }
        }

        if (this.pendingSignature) {
          this.config = {
            ...this.config,
            timeSignature: this.pendingSignature.timeSignature,
            beatUnit: this.pendingSignature.beatUnit,
            accents: this.pendingSignature.accents,
          };
          this.pendingSignature = null;
        }
      }

      // Beat-boundary tempo change
      if (this.pendingBpm !== null) {
        const nextBpm = this.pendingBpm;
        this.pendingBpm = null;
        this.rebaseEpoch(beatTime, nextBpm);
      }

      const isCountIn = this.countInRemainingBars > 0;
      const barNumber = isCountIn ? -this.countInRemainingBars : this.mainBarIndex + 1;
      const beatsInBar = getEffectiveBeatsPerBar(this.config.timeSignature, this.config.beatUnit);
      const isMutedBar = !isCountIn && isBarMuted(this.mainBarIndex, this.config.mutedBars);
      const accent: BeatAccent = this.config.accents[this.beatInBar] ?? 'normal';

      clicks.push({
        time: beatTime,
        barNumber,
        isCountIn,
        beatIndex: this.beatInBar,
        beatsInBar,
        subdivisionIndex: 0,
        isSubdivision: false,
        accent,
        audible: !isMutedBar && accent !== 'silent',
        isMutedBar,
        bpm: this.epochBpm,
        timeSignature: { ...this.config.timeSignature },
        beatUnit: this.config.beatUnit,
      });

      this.currentBeat = {
        epochStartTime: this.epochStartTime,
        epochBpm: this.epochBpm,
        beatEpochIndex: this.beatsSinceEpoch,
        barNumber,
        mainBarIndex: this.mainBarIndex,
        isCountIn,
        beatIndex: this.beatInBar,
        beatsInBar,
        timeSignature: { ...this.config.timeSignature },
        beatUnit: this.config.beatUnit,
        lastOffset: 0,
      };

      // Advance beat & bar indices for the next beat
      this.beatsSinceEpoch += 1;
      this.beatInBar += 1;
      if (this.beatInBar >= beatsInBar) {
        this.beatInBar = 0;
        if (this.countInRemainingBars > 0) {
          this.countInRemainingBars -= 1;
        } else {
          this.mainBarIndex += 1;
          if (this.config.speedTrainer.enabled) {
            this.trainerBarsInStep += 1;
            if (this.trainerBarsInStep >= this.config.speedTrainer.barsPerStep) {
              this.trainerBarsInStep = 0;
              this.pendingTrainerTransition = true;
            }
          }
        }
      }
    }

    return { clicks, stopped: false, stopTime: null };
  }
}

/**
 * Tap tempo tracker that averages recent tap intervals and resets after 2 seconds.
 */
export class TapTempoTracker {
  private readonly resetMs: number;
  private readonly maxIntervals: number;
  private lastTapMs: number | null = null;
  private intervals: number[] = [];

  constructor(resetMs = TAP_TEMPO_RESET_MS, maxIntervals = 8) {
    this.resetMs = resetMs;
    this.maxIntervals = maxIntervals;
  }

  tap(nowMs: number): number | null {
    if (this.lastTapMs === null || nowMs - this.lastTapMs > this.resetMs) {
      this.intervals = [];
      this.lastTapMs = nowMs;
      return null;
    }

    const delta = nowMs - this.lastTapMs;
    this.lastTapMs = nowMs;
    if (delta <= 0) {
      return null;
    }

    this.intervals.push(delta);
    if (this.intervals.length > this.maxIntervals) {
      this.intervals.shift();
    }

    const avgMs = this.intervals.reduce((sum, v) => sum + v, 0) / this.intervals.length;
    return clampBpm(60_000 / avgMs);
  }
}
