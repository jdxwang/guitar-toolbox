import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  chooseBestTonicSpelling,
  computeFretboardGrid,
  getAllTunings,
  parseNoteName,
  resolveTuning,
  SCALE_DEFINITIONS,
  spellScale,
} from '../../src/core/musicTheory';
import { LibraryStore } from '../../src/main/storage/libraryStore';

function getHighlightedLowStringFretsUpTo14(
  tuningId: string,
  capo: number,
  pitchView: 'written' | 'actual' = 'written'
): { frets: number[]; actualTonic: string; actualNotes: string[]; writtenNotes: string[] } {
  const tuning = resolveTuning(tuningId);
  const grid = computeFretboardGrid({
    writtenTonic: 'E',
    scaleId: 'natural-minor',
    tuning,
    capo,
    fretCount: 22,
    pitchView,
  });
  // String 6 (lowest string) is at index 5 (high E is at index 0)
  const lowString = grid.strings[5]!;
  expect(lowString.stringNumber).toBe(6);
  const frets = lowString.frets
    .filter((f) => f.physicalFret <= 14 && f.inScale)
    .map((f) => f.physicalFret);

  return {
    frets,
    actualTonic: grid.actualTonic,
    actualNotes: grid.actualScaleNotes,
    writtenNotes: grid.writtenScaleNotes,
  };
}

describe('Fretboard reference cases', () => {
  it('Standard, no capo -> 0, 2, 3, 5, 7, 8, 10, 12, 14 | Actual key E minor', () => {
    const res = getHighlightedLowStringFretsUpTo14('standard', 0);
    expect(res.frets).toEqual([0, 2, 3, 5, 7, 8, 10, 12, 14]);
    expect(res.actualTonic).toBe('E');
    expect(res.writtenNotes).toEqual(['E', 'F♯', 'G', 'A', 'B', 'C', 'D']);
    expect(res.actualNotes).toEqual(['E', 'F♯', 'G', 'A', 'B', 'C', 'D']);
  });

  it('Half step down, no capo -> 0, 2, 3, 5, 7, 8, 10, 12, 14 | Actual key E♭ minor', () => {
    const res = getHighlightedLowStringFretsUpTo14('half-step-down', 0);
    expect(res.frets).toEqual([0, 2, 3, 5, 7, 8, 10, 12, 14]);
    expect(res.actualTonic).toBe('E♭');
    expect(res.actualNotes).toEqual(['E♭', 'F', 'G♭', 'A♭', 'B♭', 'C♭', 'D♭']);
  });

  it('Drop D, no capo -> 0, 2, 4, 5, 7, 9, 10, 12, 14 | Actual key E minor', () => {
    const res = getHighlightedLowStringFretsUpTo14('drop-d', 0);
    expect(res.frets).toEqual([0, 2, 4, 5, 7, 9, 10, 12, 14]);
    expect(res.actualTonic).toBe('E');
  });

  it('Standard, capo 2 -> 2, 4, 5, 7, 9, 10, 12, 14 | Actual key F♯ minor', () => {
    const res = getHighlightedLowStringFretsUpTo14('standard', 2);
    expect(res.frets).toEqual([2, 4, 5, 7, 9, 10, 12, 14]);
    expect(res.actualTonic).toBe('F♯');
  });
});

describe('Written vs Actual pitch invariant and scale spelling', () => {
  it('never moves any highlighted dot when switching between As Written and Actual Pitch', () => {
    const tunings = getAllTunings();
    const testCapos = [0, 2, 5];
    const testScales = ['major', 'natural-minor', 'minor-pentatonic', 'phrygian-dominant'];

    for (const tuning of tunings) {
      for (const capo of testCapos) {
        for (const scaleId of testScales) {
          const written = computeFretboardGrid({
            writtenTonic: 'E',
            scaleId,
            tuning,
            capo,
            fretCount: 22,
            pitchView: 'written',
          });
          const actual = computeFretboardGrid({
            writtenTonic: 'E',
            scaleId,
            tuning,
            capo,
            fretCount: 22,
            pitchView: 'actual',
          });

          for (let s = 0; s < 6; s += 1) {
            const wFrets = written.strings[s]!.frets
              .filter((f) => f.inScale)
              .map((f) => [f.physicalFret, f.isRoot]);
            const aFrets = actual.strings[s]!.frets
              .filter((f) => f.inScale)
              .map((f) => [f.physicalFret, f.isRoot]);
            expect(aFrets).toEqual(wFrets);
          }
        }
      }
    }
  });

  it('spells every seven-note scale with each letter A-G used exactly once', () => {
    const sevenNoteScales = SCALE_DEFINITIONS.filter((s) => s.degrees.length === 7);
    expect(sevenNoteScales.length).toBeGreaterThanOrEqual(10);

    for (const scale of sevenNoteScales) {
      for (const tonic of ['C', 'E', 'E♭', 'F♯', 'B♭']) {
        const spelled = spellScale(tonic, scale.id);
        const letters = new Set(spelled.map((n) => n.noteName[0]));
        expect(letters.size).toBe(7);
      }
    }
  });

  it('includes all 17 specified scales and 9 built-in tunings, and chooses flats on ties', () => {
    expect(SCALE_DEFINITIONS).toHaveLength(17);
    expect(getAllTunings()).toHaveLength(9);

    // E♭ minor vs D♯ minor (both 6 accidentals) -> E♭
    expect(chooseBestTonicSpelling(3, 'natural-minor')).toBe('E♭');
    // G♭ major vs F♯ major (both 6 accidentals) -> G♭
    expect(chooseBestTonicSpelling(6, 'major')).toBe('G♭');
    // F♯ minor (3 sharps) vs G♭ minor (9) -> F♯
    expect(chooseBestTonicSpelling(6, 'natural-minor')).toBe('F♯');

    // Note parser accepts ASCII and Unicode accidentals
    expect(parseNoteName('F#')?.normalized).toBe('F♯');
    expect(parseNoteName('Eb')?.normalized).toBe('E♭');
  });

  it('numbers written frets from the capo and actual frets from the nut', () => {
    const tuning = resolveTuning('standard');
    const written = computeFretboardGrid({
      writtenTonic: 'E',
      scaleId: 'natural-minor',
      tuning,
      capo: 2,
      fretCount: 12,
      pitchView: 'written',
    });
    const actual = computeFretboardGrid({
      writtenTonic: 'E',
      scaleId: 'natural-minor',
      tuning,
      capo: 2,
      fretCount: 12,
      pitchView: 'actual',
    });

    const wLow = written.strings[5]!;
    expect(wLow.frets[0]?.behindCapo).toBe(true);
    expect(wLow.frets[1]?.behindCapo).toBe(true);
    expect(wLow.frets[2]?.displayedFretNumber).toBe(0);
    expect(wLow.frets[4]?.displayedFretNumber).toBe(2);

    const aLow = actual.strings[5]!;
    expect(aLow.frets[2]?.displayedFretNumber).toBe(2);
    expect(aLow.frets[4]?.displayedFretNumber).toBe(4);
  });
});

describe('LibraryStore custom tunings persistence', () => {
  it('saves, reloads, and deletes custom tunings in shared settings.json', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-fretboard-tuning-'));
    try {
      const store = new LibraryStore('device-a');
      await store.open(tmpDir, { disableAutoRefresh: true });

      const saved = await store.saveCustomTuning({
        name: 'Open C',
        notes: ['C', 'G', 'C', 'G', 'C', 'E'],
        writtenShift: 0,
      });
      expect(saved).toHaveLength(1);
      expect(saved[0]?.name).toBe('Open C');
      expect(saved[0]?.notes).toEqual(['C', 'G', 'C', 'G', 'C', 'E']);

      const id = saved[0]!.id;
      await store.close();

      // Reopen on another device
      const store2 = new LibraryStore('device-b');
      const reopened = await store2.open(tmpDir, { disableAutoRefresh: true });
      expect(reopened.status).toBe('opened');
      if (reopened.status === 'opened') {
        expect(reopened.state.settings.customTunings).toHaveLength(1);
        expect(reopened.state.settings.customTunings[0]?.name).toBe('Open C');
      }

      const afterDel = await store2.deleteCustomTuning(id);
      expect(afterDel).toHaveLength(0);
      await store2.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
