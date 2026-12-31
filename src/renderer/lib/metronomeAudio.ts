import {
  clampBpm,
  MetronomeScheduler,
  type AccentSoundId,
  type BeatAccent,
  type ClickSoundId,
  type MetronomeBeatUnit,
  type MetronomeConfig,
  type ScheduledClick,
} from '../../core/metronome';
import type { TimeSignature } from '../../core/schemas';

const LOOKAHEAD_SEC = 0.15;
const SCHEDULER_INTERVAL_MS = 25;
const START_LEAD_SEC = 0.02;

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

export interface MetronomeEngineCallbacks {
  onBeat: (beat: VisualBeatState | null) => void;
  onRunningChange: (running: boolean, activeBpm: number) => void;
}

export class MetronomeAudioEngine {
  private readonly scheduler: MetronomeScheduler;
  private readonly callbacks: MetronomeEngineCallbacks;

  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private volume = 0.8;
  private running = false;
  private schedulerTimer: number | null = null;
  private rafId: number | null = null;

  private visualQueue: Array<{ click: ScheduledClick; bpmVersion: number }> = [];
  private scheduledStopTime: number | null = null;
  private lastReportedBpm: number | null = null;
  private userBpmVersion = 0;

  constructor(initialConfig: MetronomeConfig, callbacks: MetronomeEngineCallbacks) {
    this.scheduler = new MetronomeScheduler(initialConfig);
    this.callbacks = callbacks;
  }

  isRunning(): boolean {
    return this.running;
  }

  getConfig(): MetronomeConfig {
    return this.scheduler.getConfig();
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.masterGain && this.audioCtx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.audioCtx.currentTime, 0.01);
    }
  }

  setBpm(bpm: number): void {
    const clamped = clampBpm(bpm);
    this.scheduler.setBpm(clamped);
    if (this.running) {
      this.userBpmVersion += 1;
      this.lastReportedBpm = clamped;
    }
  }

  setTimeSignature(
    ts: TimeSignature,
    beatUnit?: MetronomeBeatUnit,
    accents?: readonly BeatAccent[]
  ): void {
    this.scheduler.setTimeSignature(ts, beatUnit, accents);
  }

  updateOptions(
    patch: Parameters<MetronomeScheduler['updateOptions']>[0]
  ): void {
    this.scheduler.updateOptions(patch);
  }

  applyConfig(config: MetronomeConfig): void {
    this.scheduler.applyConfig(config);
    if (this.running) {
      const targetBpm = config.speedTrainer.enabled
        ? clampBpm(config.speedTrainer.startBpm)
        : clampBpm(config.bpm);
      this.userBpmVersion += 1;
      this.lastReportedBpm = targetBpm;
    }
  }

  private ensureAudioContext(): AudioContext {
    if (!this.audioCtx) {
      this.audioCtx = new AudioContext();
      this.masterGain = this.audioCtx.createGain();
      this.masterGain.gain.value = this.volume;
      this.masterGain.connect(this.audioCtx.destination);
      this.noiseBuffer = this.createNoiseBuffer(this.audioCtx);
    }
    return this.audioCtx;
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 0.05));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  async start(): Promise<void> {
    if (this.running) return;
    const ctx = this.ensureAudioContext();
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Ignore resume errors in headless/no-audio test environments
      }
    }

    this.visualQueue = [];
    this.scheduledStopTime = null;
    this.userBpmVersion = 0;
    this.running = true;

    const startTime = ctx.currentTime + START_LEAD_SEC;
    this.scheduler.start(startTime);
    const activeBpm = this.scheduler.getActiveBpm();
    this.lastReportedBpm = activeBpm;
    this.callbacks.onRunningChange(true, activeBpm);

    // Schedule initial lookahead window immediately
    this.tickScheduler();

    this.schedulerTimer = window.setInterval(() => {
      this.tickScheduler();
    }, SCHEDULER_INTERVAL_MS);

    this.startVisualLoop();
  }

  stop(): void {
    if (!this.running && this.schedulerTimer === null && this.rafId === null) {
      return;
    }
    this.running = false;
    this.scheduledStopTime = null;
    this.visualQueue = [];
    this.lastReportedBpm = null;
    this.userBpmVersion = 0;
    this.scheduler.stop();

    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.callbacks.onBeat(null);
    this.callbacks.onRunningChange(false, this.scheduler.getActiveBpm());
  }

  destroy(): void {
    this.stop();
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
      this.masterGain = null;
      this.noiseBuffer = null;
    }
  }

  private tickScheduler(): void {
    if (!this.running || !this.audioCtx) return;

    const now = this.audioCtx.currentTime;
    if (this.scheduledStopTime !== null) {
      if (now >= this.scheduledStopTime) {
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
        this.visualQueue.push({ click, bpmVersion: this.userBpmVersion });
      }
    }

    if (result.stopped) {
      this.scheduledStopTime = result.stopTime ?? now;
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

      let latestDue: { click: ScheduledClick; bpmVersion: number } | null = null;
      while (this.visualQueue.length > 0) {
        const head = this.visualQueue[0];
        if (!head || head.click.time > now + 0.004) {
          break;
        }
        latestDue = this.visualQueue.shift() ?? null;
      }

      if (latestDue) {
        const { click, bpmVersion } = latestDue;
        if (bpmVersion === this.userBpmVersion && this.lastReportedBpm !== click.bpm) {
          this.lastReportedBpm = click.bpm;
          this.callbacks.onRunningChange(true, click.bpm);
        }
        this.callbacks.onBeat({
          barNumber: click.barNumber,
          isCountIn: click.isCountIn,
          beatIndex: click.beatIndex,
          beatsInBar: click.beatsInBar,
          isMutedBar: click.isMutedBar,
          accent: click.accent,
          bpm: click.bpm,
          timeSignature: click.timeSignature,
          beatUnit: click.beatUnit,
        });
      }

      if (this.scheduledStopTime !== null && now >= this.scheduledStopTime) {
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
    const dest = this.masterGain;
    if (!ctx || !dest) return;

    const t = Math.max(ctx.currentTime, click.time);
    const isSub = click.isSubdivision;
    const isAccent = !isSub && click.accent === 'accent';

    if (isAccent) {
      this.triggerAccentSound(ctx, dest, t, accentSound);
    } else {
      this.triggerClickSound(ctx, dest, t, clickSound, isSub ? 0.5 : 0.85, isSub ? 1.18 : 1.0);
    }
  }

  private triggerClickSound(
    ctx: AudioContext,
    dest: AudioNode,
    time: number,
    sound: ClickSoundId,
    gainLevel: number,
    pitchMul: number
  ): void {
    if (sound === 'woodblock') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(840 * pitchMul, time);
      osc.frequency.exponentialRampToValueAtTime(600 * pitchMul, time + 0.03);

      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(gainLevel, time + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.036);

      osc.connect(gain);
      gain.connect(dest);
      osc.start(time);
      osc.stop(time + 0.04);
      return;
    }

    if (sound === 'click') {
      // Crisp filtered transient + short high sine
      if (this.noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(2200 * pitchMul, time);
        filter.Q.setValueAtTime(2.5, time);

        const nGain = ctx.createGain();
        nGain.gain.setValueAtTime(gainLevel * 0.9, time);
        nGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.016);

        src.connect(filter);
        filter.connect(nGain);
        nGain.connect(dest);
        src.start(time);
        src.stop(time + 0.02);
      }

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1450 * pitchMul, time);
      gain.gain.setValueAtTime(gainLevel * 0.6, time);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.018);

      osc.connect(gain);
      gain.connect(dest);
      osc.start(time);
      osc.stop(time + 0.022);
      return;
    }

    // 'beep'
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880 * pitchMul, time);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(gainLevel * 0.75, time + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.04);

    osc.connect(gain);
    gain.connect(dest);
    osc.start(time);
    osc.stop(time + 0.045);
  }

  private triggerAccentSound(
    ctx: AudioContext,
    dest: AudioNode,
    time: number,
    sound: AccentSoundId
  ): void {
    if (sound === 'high-woodblock') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1280, time);
      osc.frequency.exponentialRampToValueAtTime(940, time + 0.032);

      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(1.0, time + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.042);

      osc.connect(gain);
      gain.connect(dest);
      osc.start(time);
      osc.stop(time + 0.046);
      return;
    }

    if (sound === 'bell') {
      const freqs = [1760, 2640];
      for (let i = 0; i < freqs.length; i += 1) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freqs[i] ?? 1760, time);
        gain.gain.setValueAtTime(0.0001, time);
        gain.gain.linearRampToValueAtTime(i === 0 ? 0.75 : 0.35, time + 0.002);
        gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.075);

        osc.connect(gain);
        gain.connect(dest);
        osc.start(time);
        osc.stop(time + 0.08);
      }
      return;
    }

    if (sound === 'rim') {
      if (this.noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const filter = ctx.createBiquadFilter();
        filter.type = 'highpass';
        filter.frequency.setValueAtTime(1800, time);

        const nGain = ctx.createGain();
        nGain.gain.setValueAtTime(0.95, time);
        nGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.022);

        src.connect(filter);
        filter.connect(nGain);
        nGain.connect(dest);
        src.start(time);
        src.stop(time + 0.025);
      }

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1850, time);
      osc.frequency.exponentialRampToValueAtTime(1200, time + 0.02);
      gain.gain.setValueAtTime(0.85, time);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.024);

      osc.connect(gain);
      gain.connect(dest);
      osc.start(time);
      osc.stop(time + 0.028);
      return;
    }

    // 'high-beep'
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1320, time);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.9, time + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);

    osc.connect(gain);
    gain.connect(dest);
    osc.start(time);
    osc.stop(time + 0.05);
  }
}
