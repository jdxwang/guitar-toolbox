import type { AccentSoundId, ClickSoundId } from '../../core/metronome';

export interface MetronomeSampleBank {
  clicks: Record<ClickSoundId, AudioBuffer>;
  accents: Record<AccentSoundId, AudioBuffer>;
}

const CLICK_LEVEL = 0.85;
export const SUBTICK_GAIN_RATIO = 0.5 / CLICK_LEVEL;

function createNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.05));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    data[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

function renderBuffer(
  sampleRate: number,
  durationSec: number,
  build: (ctx: OfflineAudioContext) => void
): Promise<AudioBuffer> {
  const frameCount = Math.max(1, Math.ceil(sampleRate * durationSec));
  const offline = new OfflineAudioContext(1, frameCount, sampleRate);
  build(offline);
  return offline.startRendering();
}

function renderClickSound(sampleRate: number, sound: ClickSoundId): Promise<AudioBuffer> {
  const gainLevel = CLICK_LEVEL;
  const time = 0;

  if (sound === 'woodblock') {
    return renderBuffer(sampleRate, 0.045, (ctx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(840, time);
      osc.frequency.exponentialRampToValueAtTime(600, time + 0.03);

      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(gainLevel, time + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.036);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(time);
      osc.stop(time + 0.04);
    });
  }

  if (sound === 'click') {
    return renderBuffer(sampleRate, 0.025, (ctx) => {
      const noiseBuffer = createNoiseBuffer(ctx);
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(2200, time);
      filter.Q.setValueAtTime(2.5, time);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(gainLevel * 0.9, time);
      nGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.016);

      src.connect(filter);
      filter.connect(nGain);
      nGain.connect(ctx.destination);
      src.start(time);
      src.stop(time + 0.02);

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1450, time);
      gain.gain.setValueAtTime(gainLevel * 0.6, time);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.018);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(time);
      osc.stop(time + 0.022);
    });
  }

  // 'beep'
  return renderBuffer(sampleRate, 0.05, (ctx) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, time);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(gainLevel * 0.75, time + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.04);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.045);
  });
}

function renderAccentSound(sampleRate: number, sound: AccentSoundId): Promise<AudioBuffer> {
  const time = 0;

  if (sound === 'high-woodblock') {
    return renderBuffer(sampleRate, 0.05, (ctx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1280, time);
      osc.frequency.exponentialRampToValueAtTime(940, time + 0.032);

      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(1.0, time + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.042);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(time);
      osc.stop(time + 0.046);
    });
  }

  if (sound === 'bell') {
    return renderBuffer(sampleRate, 0.085, (ctx) => {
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
        gain.connect(ctx.destination);
        osc.start(time);
        osc.stop(time + 0.08);
      }
    });
  }

  if (sound === 'rim') {
    return renderBuffer(sampleRate, 0.032, (ctx) => {
      const noiseBuffer = createNoiseBuffer(ctx);
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.setValueAtTime(1800, time);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.95, time);
      nGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.022);

      src.connect(filter);
      filter.connect(nGain);
      nGain.connect(ctx.destination);
      src.start(time);
      src.stop(time + 0.025);

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1850, time);
      osc.frequency.exponentialRampToValueAtTime(1200, time + 0.02);
      gain.gain.setValueAtTime(0.85, time);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.024);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(time);
      osc.stop(time + 0.028);
    });
  }

  // 'high-beep'
  return renderBuffer(sampleRate, 0.055, (ctx) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1320, time);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.9, time + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.05);
  });
}

export async function renderMetronomeSamples(sampleRate: number): Promise<MetronomeSampleBank> {
  const [woodblock, click, beep, highWoodblock, bell, rim, highBeep] = await Promise.all([
    renderClickSound(sampleRate, 'woodblock'),
    renderClickSound(sampleRate, 'click'),
    renderClickSound(sampleRate, 'beep'),
    renderAccentSound(sampleRate, 'high-woodblock'),
    renderAccentSound(sampleRate, 'bell'),
    renderAccentSound(sampleRate, 'rim'),
    renderAccentSound(sampleRate, 'high-beep'),
  ]);

  return {
    clicks: {
      woodblock,
      click,
      beep,
    },
    accents: {
      'high-woodblock': highWoodblock,
      bell,
      rim,
      'high-beep': highBeep,
    },
  };
}
