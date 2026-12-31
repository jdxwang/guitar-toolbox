import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultMetronomeConfig,
  MetronomeScheduler,
} from '../../src/core/metronome';
import type { SongRecord } from '../../src/core/schemas';
import { getPdfPageCount } from '../../src/main/storage/pdfMeta';
import {
  computeFretboardSongPatch,
  parseCustomWrittenShift,
  reconcileFretboardAfterSave,
  type FretboardExploreState,
} from '../../src/renderer/components/FretboardDrawer';
import { MetronomeAudioEngine } from '../../src/renderer/lib/metronomeAudio';

const PDF_PADDING = Buffer.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41,
  0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80,
  0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

function padPassword(password: string): Buffer {
  const bytes = Buffer.from(password, 'latin1');
  if (bytes.length >= 32) return bytes.subarray(0, 32);
  return Buffer.concat([bytes, PDF_PADDING.subarray(0, 32 - bytes.length)]);
}

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + s[i]! + key[i % key.length]!) & 0xff;
    const tmp = s[i]!;
    s[i] = s[j]!;
    s[j] = tmp;
  }
  const out = Buffer.alloc(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k += 1) {
    i = (i + 1) & 0xff;
    j = (j + s[i]!) & 0xff;
    const tmp = s[i]!;
    s[i] = s[j]!;
    s[j] = tmp;
    out[k] = data[k]! ^ s[(s[i]! + s[j]!) & 0xff]!;
  }
  return out;
}

function md5(buf: Buffer): Buffer {
  return crypto.createHash('md5').update(buf).digest();
}

/**
 * Generates a valid RC4-40 (Standard Security Handler V=1, R=2) encrypted PDF.
 * With userPassword = '', it opens without a password (e.g. print/copy restricted).
 * With non-empty userPassword, pdf.js throws PasswordException.
 */
async function createEncryptedPdf(
  filePath: string,
  pageCount: number,
  options: { userPassword: string; ownerPassword: string }
): Promise<void> {
  const fileId = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
  const permissions = -64; // disallow printing and copying
  const pBuf = Buffer.alloc(4);
  pBuf.writeInt32LE(permissions, 0);

  const ownerKey = md5(padPassword(options.ownerPassword)).subarray(0, 5);
  const oEntry = rc4(ownerKey, padPassword(options.userPassword));
  const encKey = md5(
    Buffer.concat([padPassword(options.userPassword), oEntry, pBuf, fileId])
  ).subarray(0, 5);
  const uEntry = rc4(encKey, PDF_PADDING);

  const pageObjNums: number[] = [];
  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3..3+pageCount-1: Page objects, last: Encrypt dict
  for (let i = 0; i < pageCount; i += 1) {
    pageObjNums.push(3 + i);
  }
  const encryptObjNum = 3 + pageCount;

  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageCount} >>\nendobj\n`
  );
  for (const num of pageObjNums) {
    objects.push(
      `${num} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>\nendobj\n`
    );
  }
  objects.push(
    `${encryptObjNum} 0 obj\n<< /Filter /Standard /V 1 /R 2 /O <${oEntry.toString('hex')}> /U <${uEntry.toString('hex')}> /P ${permissions} >>\nendobj\n`
  );

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const idHex = fileId.toString('hex');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt ${encryptObjNum} 0 R /ID [<${idHex}><${idHex}>] >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  await fs.writeFile(filePath, pdf, 'utf8');
}

describe('Phase 6: #37 MetronomeScheduler applies pending changes on stop', () => {
  it('commits pending BPM when stopped before the next beat', () => {
    const scheduler = new MetronomeScheduler(createDefaultMetronomeConfig());
    scheduler.start(0);
    scheduler.advanceUntil(0.1); // beat 1 at 120 BPM

    scheduler.setBpm(148);
    // Stop immediately without advancing to the next beat
    scheduler.stop();

    expect(scheduler.getConfig().bpm).toBe(148);
    expect(scheduler.getActiveBpm()).toBe(148);

    // Next start plays at 148 BPM
    scheduler.start(10);
    const res = scheduler.advanceUntil(10.1);
    expect(res.clicks[0]?.bpm).toBe(148);
  });

  it('commits pending time signature, beat unit, and beat accents when stopped mid-bar', () => {
    const scheduler = new MetronomeScheduler(createDefaultMetronomeConfig());
    scheduler.start(0);
    scheduler.advanceUntil(0.6); // mid-bar of 4/4 (beats 1 and 2)

    scheduler.setTimeSignature({ beats: 3, unit: 4 }, 'bottom', ['accent', 'normal', 'normal']);
    scheduler.updateOptions({ accents: ['accent', 'silent', 'accent'] });
    scheduler.stop();

    const cfg = scheduler.getConfig();
    expect(cfg.timeSignature).toEqual({ beats: 3, unit: 4 });
    expect(cfg.beatUnit).toBe('bottom');
    expect(cfg.accents).toEqual(['accent', 'silent', 'accent']);

    // Next start plays 3/4 with the updated accents
    scheduler.start(10);
    const res = scheduler.advanceUntil(11.6);
    const mainBeats = res.clicks.filter((c) => !c.isSubdivision);
    expect(mainBeats[0]?.beatsInBar).toBe(3);
    expect(mainBeats.slice(0, 3).map((b) => b.accent)).toEqual(['accent', 'silent', 'accent']);
  });

  it('preserves another song tempo and time signature when switched mid-bar and stopped', () => {
    const scheduler = new MetronomeScheduler(createDefaultMetronomeConfig());
    scheduler.start(0);
    scheduler.advanceUntil(0.5);

    // Simulate selecting a 6/8 song at 92 BPM mid-bar then stopping immediately
    scheduler.setBpm(92);
    scheduler.setTimeSignature({ beats: 6, unit: 8 }, 'bottom');
    scheduler.stop();

    expect(scheduler.getConfig().bpm).toBe(92);
    expect(scheduler.getConfig().timeSignature).toEqual({ beats: 6, unit: 8 });
  });

  it('does not let stale pending values overwrite newer changes after speed trainer auto-stop', () => {
    const config = createDefaultMetronomeConfig();
    config.bpm = 100;
    config.timeSignature = { beats: 2, unit: 4 };
    config.accents = ['accent', 'normal'];
    config.speedTrainer = {
      enabled: true,
      startBpm: 100,
      endBpm: 100,
      stepBpm: 5,
      barsPerStep: 1,
      endBehavior: 'stop',
    };

    const scheduler = new MetronomeScheduler(config);
    scheduler.start(0);
    // Advance through both beats of bar 1 (at 100 BPM, beat 0 = 0s, beat 1 = 0.6s, bar 2 = 1.2s)
    scheduler.advanceUntil(0.7);

    // Queue pending changes just before the bar line
    scheduler.setBpm(101);
    scheduler.setTimeSignature({ beats: 3, unit: 4 }, 'bottom');

    // Trainer stops the scheduler at the bar boundary
    const res = scheduler.advanceUntil(1.3);
    expect(res.stopped).toBe(true);

    // User makes newer changes in the gap before engine.stop() runs
    scheduler.setBpm(105);
    scheduler.setTimeSignature({ beats: 5, unit: 4 }, 'bottom');

    scheduler.stop();

    expect(scheduler.getConfig().bpm).toBe(105);
    expect(scheduler.getConfig().timeSignature).toEqual({ beats: 5, unit: 4 });
  });
});

describe('Phase 6: #38 MetronomeAudioEngine ignores stale BPM during rapid tempo changes', () => {
  let fakeNow = 0;
  let rafCallback: FrameRequestCallback | null = null;
  let intervalCallback: (() => void) | null = null;

  beforeEach(() => {
    fakeNow = 0;
    rafCallback = null;
    intervalCallback = null;

    class FakeAudioContext {
      sampleRate = 44100;
      state = 'running';
      destination = {};
      get currentTime() {
        return fakeNow;
      }
      resume() {
        return Promise.resolve();
      }
      close() {
        return Promise.resolve();
      }
      createGain() {
        return {
          gain: {
            value: 1,
            cancelScheduledValues: vi.fn(),
            setValueAtTime: vi.fn(),
            linearRampToValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
            setTargetAtTime: vi.fn(),
          },
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
      }
      createBuffer(_channels: number, length: number) {
        return { getChannelData: () => new Float32Array(length) };
      }
      createBufferSource() {
        return {
          buffer: null,
          playbackRate: { value: 1 },
          onended: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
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
        return Promise.resolve({ length: this.length, sampleRate: this.sampleRate });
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
        cb();
        return 1;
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

  it('never reports stale queued BPMs while user steps tempo rapidly from 120 to 165', async () => {
    const reportedBpms: number[] = [];
    const engine = new MetronomeAudioEngine(createDefaultMetronomeConfig(), {
      onBeat: vi.fn(),
      onRunningChange: (running, bpm) => {
        if (running) reportedBpms.push(bpm);
      },
    });

    await engine.start();
    expect(reportedBpms).toEqual([120]);
    reportedBpms.length = 0;

    // Simulate holding ArrowUp: 45 rapid steps across multiple audio beats & rAF ticks
    let currentBpm = 120;
    for (let i = 0; i < 45; i += 1) {
      currentBpm += 1;
      engine.setBpm(currentBpm);
      fakeNow += 0.03;
      intervalCallback?.();
      rafCallback?.(fakeNow * 1000);
    }

    // Advance well past lookahead so all queued clicks flush
    for (let i = 0; i < 20; i += 1) {
      fakeNow += 0.05;
      intervalCallback?.();
      rafCallback?.(fakeNow * 1000);
    }

    // Every user step was reported straight away in order, and no stale BPM ever returned
    expect(reportedBpms).toEqual(Array.from({ length: 45 }, (_, i) => 121 + i));
    engine.stop();
    expect(engine.getConfig().bpm).toBe(165);
  });

  it('still reports speed trainer tempo steps when no user change is pending', async () => {
    const reportedBpms: number[] = [];
    const config = createDefaultMetronomeConfig();
    config.bpm = 100;
    config.timeSignature = { beats: 2, unit: 4 };
    config.accents = ['accent', 'normal'];
    config.speedTrainer = {
      enabled: true,
      startBpm: 100,
      endBpm: 120,
      stepBpm: 10,
      barsPerStep: 1,
      endBehavior: 'hold',
    };

    const engine = new MetronomeAudioEngine(config, {
      onBeat: vi.fn(),
      onRunningChange: (running, bpm) => {
        if (running) reportedBpms.push(bpm);
      },
    });

    await engine.start();
    expect(reportedBpms).toEqual([100]);

    // Advance 3 seconds (at 100 BPM 2/4, 1 bar = 1.2s -> should step to 110 then 120)
    for (let i = 0; i < 60; i += 1) {
      fakeNow += 0.05;
      intervalCallback?.();
      rafCallback?.(fakeNow * 1000);
    }

    expect(reportedBpms).toContain(110);
    expect(reportedBpms).toContain(120);
    engine.destroy();
  });
});

describe('Phase 6: #40 Restricted, password-protected, and damaged PDFs', () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-pdf-restricted-'));
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('counts pages of a restricted PDF that opens without a password', async () => {
    const restrictedPdf = path.join(tmpRoot, 'restricted.pdf');
    await createEncryptedPdf(restrictedPdf, 3, {
      userPassword: '',
      ownerPassword: 'owner-only-password',
    });

    expect(await getPdfPageCount(restrictedPdf)).toBe(3);
  });

  it('rejects a password-protected PDF with a clear message', async () => {
    const lockedPdf = path.join(tmpRoot, 'locked.pdf');
    await createEncryptedPdf(lockedPdf, 2, {
      userPassword: 'user-secret',
      ownerPassword: 'owner-secret',
    });

    await expect(getPdfPageCount(lockedPdf)).rejects.toThrow(/password-protected/i);
  });

  it('rejects a damaged PDF cleanly', async () => {
    const damagedPdf = path.join(tmpRoot, 'damaged.pdf');
    await fs.writeFile(damagedPdf, '%PDF-1.7\n%%corrupted-body\n', 'utf8');

    await expect(getPdfPageCount(damagedPdf)).rejects.toThrow(/Could not read PDF file/i);
  });
});

describe('Phase 6: #41 computeFretboardSongPatch (D32)', () => {
  const baseUnsetSong: SongRecord = {
    schemaVersion: 1,
    id: 'song-1',
    title: 'Unset Song',
    artist: '',
    attachments: [{ id: 'att-1', type: 'pdf', documentId: 'doc-1', startPage: 1, endPage: 2 }],
    key: null,
    tuningId: null,
    capo: 0,
    targetBpm: null,
    timeSignature: null,
    sections: [],
    notes: '',
    archived: false,
    updatedAt: '2026-12-31T00:00:00.000Z',
  };

  it('leaves key and tuning unset when only capo is changed', () => {
    const explore: FretboardExploreState = {
      writtenTonic: 'E',
      scaleId: 'natural-minor',
      tuningId: 'standard',
      capo: 2,
      touched: { key: false, tuning: false, capo: true },
    };

    const patch = computeFretboardSongPatch(baseUnsetSong, explore);
    expect(patch).toEqual({
      key: null,
      tuningId: null,
      capo: 2,
      hasChanges: true,
    });
  });

  it('allows saving E natural minor to a song without a key when explicitly chosen', () => {
    const explore: FretboardExploreState = {
      writtenTonic: 'E',
      scaleId: 'natural-minor',
      tuningId: 'standard',
      capo: 0,
      touched: { key: true, tuning: false, capo: false },
    };

    const patch = computeFretboardSongPatch(baseUnsetSong, explore);
    expect(patch).toEqual({
      key: { tonic: 'E', scaleId: 'natural-minor' },
      tuningId: null,
      capo: 0,
      hasChanges: true,
    });
  });

  it('reports no changes when nothing was touched on an unset song', () => {
    const explore: FretboardExploreState = {
      writtenTonic: 'E',
      scaleId: 'natural-minor',
      tuningId: 'standard',
      capo: 0,
      touched: { key: false, tuning: false, capo: false },
    };

    const patch = computeFretboardSongPatch(baseUnsetSong, explore);
    expect(patch.hasChanges).toBe(false);
  });

  it('allows replacing a deleted/missing tuning ID with standard when explicitly chosen', () => {
    const songWithDeletedTuning: SongRecord = {
      ...baseUnsetSong,
      tuningId: 'custom-deleted-id',
    };
    const explore: FretboardExploreState = {
      writtenTonic: 'E',
      scaleId: 'natural-minor',
      tuningId: 'standard',
      capo: 0,
      touched: { key: false, tuning: true, capo: false },
    };

    const patch = computeFretboardSongPatch(songWithDeletedTuning, explore);
    expect(patch).toEqual({
      key: null,
      tuningId: 'standard',
      capo: 0,
      hasChanges: true,
    });
  });

  it('reconcileFretboardAfterSave clears only fields still matching the saved patch and refreshes untouched fields', () => {
    const savedPatch = computeFretboardSongPatch(baseUnsetSong, {
      writtenTonic: 'E',
      scaleId: 'natural-minor',
      tuningId: 'standard',
      capo: 2,
      touched: { key: false, tuning: false, capo: true },
    });
    const updatedAfterCapo: SongRecord = { ...baseUnsetSong, capo: 2 };

    // While the capo=2 save was in flight, user changed key to A major and capo to 4
    const inFlight: FretboardExploreState = {
      writtenTonic: 'A',
      scaleId: 'major',
      tuningId: 'standard',
      capo: 4,
      touched: { key: true, tuning: false, capo: true },
    };
    const afterInFlight = reconcileFretboardAfterSave(inFlight, updatedAfterCapo, savedPatch);
    expect(afterInFlight.writtenTonic).toBe('A');
    expect(afterInFlight.scaleId).toBe('major');
    expect(afterInFlight.capo).toBe(4);
    expect(afterInFlight.touched).toEqual({ key: true, tuning: false, capo: true });

    // If nothing changed during the save, capo touched flag clears cleanly
    const unchanged: FretboardExploreState = {
      writtenTonic: 'E',
      scaleId: 'natural-minor',
      tuningId: 'standard',
      capo: 2,
      touched: { key: false, tuning: false, capo: true },
    };
    const afterUnchanged = reconcileFretboardAfterSave(unchanged, updatedAfterCapo, savedPatch);
    expect(afterUnchanged.capo).toBe(2);
    expect(afterUnchanged.touched).toEqual({ key: false, tuning: false, capo: false });

    // Returning to song A mid-save (after switching A -> B -> A) refreshes untouched fields to saved G
    const songInE: SongRecord = {
      ...baseUnsetSong,
      key: { tonic: 'E', scaleId: 'natural-minor' },
    };
    const keySavePatch = computeFretboardSongPatch(songInE, {
      writtenTonic: 'G',
      scaleId: 'natural-minor',
      tuningId: 'standard',
      capo: 0,
      touched: { key: true, tuning: false, capo: false },
    });
    const savedSongInG: SongRecord = {
      ...songInE,
      key: { tonic: 'G', scaleId: 'natural-minor' },
    };
    const returnedState: FretboardExploreState = {
      writtenTonic: 'E',
      scaleId: 'natural-minor',
      tuningId: 'standard',
      capo: 0,
      touched: { key: false, tuning: false, capo: false },
    };
    const refreshed = reconcileFretboardAfterSave(returnedState, savedSongInG, keySavePatch);
    expect(refreshed.writtenTonic).toBe('G');
    expect(refreshed.scaleId).toBe('natural-minor');
    expect(refreshed.touched).toEqual({ key: false, tuning: false, capo: false });
  });
});

describe('parseCustomWrittenShift', () => {
  it('parses empty, signed integers, leading zeros, and normalises -0 to 0', () => {
    expect(parseCustomWrittenShift('')).toEqual({ status: 'empty', value: 0 });
    expect(parseCustomWrittenShift('   ')).toEqual({ status: 'empty', value: 0 });
    expect(parseCustomWrittenShift('+2')).toEqual({ status: 'valid', value: 2 });
    expect(parseCustomWrittenShift(' -02 ')).toEqual({ status: 'valid', value: -2 });
    expect(parseCustomWrittenShift('12')).toEqual({ status: 'valid', value: 12 });
    expect(parseCustomWrittenShift('-12')).toEqual({ status: 'valid', value: -12 });

    const negZero = parseCustomWrittenShift('-0');
    expect(negZero).toEqual({ status: 'valid', value: 0 });
    if (negZero.status === 'valid') {
      expect(Object.is(negZero.value, 0)).toBe(true);
    }
  });

  it('flags out-of-range and invalid inputs without clamping or coercing to 0', () => {
    expect(parseCustomWrittenShift('15')).toEqual({ status: 'out-of-range' });
    expect(parseCustomWrittenShift('-13')).toEqual({ status: 'out-of-range' });
    expect(parseCustomWrittenShift('+13')).toEqual({ status: 'out-of-range' });
    expect(parseCustomWrittenShift('abc')).toEqual({ status: 'invalid' });
    expect(parseCustomWrittenShift('2.5')).toEqual({ status: 'invalid' });
    expect(parseCustomWrittenShift('+')).toEqual({ status: 'invalid' });
    expect(parseCustomWrittenShift('--2')).toEqual({ status: 'invalid' });
  });
});
