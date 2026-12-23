import { BUILT_IN_TUNINGS } from './constants';
import type { CustomTuning } from './schemas';

export type FretCount = 12 | 15 | 22 | 24;
export const FRET_COUNT_OPTIONS: readonly FretCount[] = [12, 15, 22, 24] as const;
export const DEFAULT_FRET_COUNT: FretCount = 22;

export type FretboardPitchView = 'written' | 'actual';
export type FretboardLabelMode = 'note' | 'interval';

export interface ScaleDegreeSpec {
  interval: string;
  degreeNumber: number; // 1..7 diatonic letter step
  semitones: number; // 0..11
}

export interface ScaleDefinition {
  id: string;
  name: string;
  degrees: readonly ScaleDegreeSpec[];
}

export interface TuningDefinition {
  id: string;
  name: string;
  /** Six sounding open-string notes from lowest (string 6) to highest (string 1). */
  notes: readonly [string, string, string, string, string, string];
  writtenShift: number;
  isCustom?: boolean;
}

export const SCALE_DEFINITIONS: readonly ScaleDefinition[] = [
  {
    id: 'major',
    name: 'Major (Ionian)',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '2', degreeNumber: 2, semitones: 2 },
      { interval: '3', degreeNumber: 3, semitones: 4 },
      { interval: '4', degreeNumber: 4, semitones: 5 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '6', degreeNumber: 6, semitones: 9 },
      { interval: '7', degreeNumber: 7, semitones: 11 },
    ],
  },
  {
    id: 'natural-minor',
    name: 'Natural Minor (Aeolian)',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '2', degreeNumber: 2, semitones: 2 },
      { interval: '♭3', degreeNumber: 3, semitones: 3 },
      { interval: '4', degreeNumber: 4, semitones: 5 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '♭6', degreeNumber: 6, semitones: 8 },
      { interval: '♭7', degreeNumber: 7, semitones: 10 },
    ],
  },
  {
    id: 'harmonic-minor',
    name: 'Harmonic Minor',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '2', degreeNumber: 2, semitones: 2 },
      { interval: '♭3', degreeNumber: 3, semitones: 3 },
      { interval: '4', degreeNumber: 4, semitones: 5 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '♭6', degreeNumber: 6, semitones: 8 },
      { interval: '7', degreeNumber: 7, semitones: 11 },
    ],
  },
  {
    id: 'melodic-minor',
    name: 'Melodic Minor (ascending)',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '2', degreeNumber: 2, semitones: 2 },
      { interval: '♭3', degreeNumber: 3, semitones: 3 },
      { interval: '4', degreeNumber: 4, semitones: 5 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '6', degreeNumber: 6, semitones: 9 },
      { interval: '7', degreeNumber: 7, semitones: 11 },
    ],
  },
  {
    id: 'major-pentatonic',
    name: 'Major Pentatonic',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '2', degreeNumber: 2, semitones: 2 },
      { interval: '3', degreeNumber: 3, semitones: 4 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '6', degreeNumber: 6, semitones: 9 },
    ],
  },
  {
    id: 'minor-pentatonic',
    name: 'Minor Pentatonic',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '♭3', degreeNumber: 3, semitones: 3 },
      { interval: '4', degreeNumber: 4, semitones: 5 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '♭7', degreeNumber: 7, semitones: 10 },
    ],
  },
  {
    id: 'major-blues',
    name: 'Major Blues',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '2', degreeNumber: 2, semitones: 2 },
      { interval: '♭3', degreeNumber: 3, semitones: 3 },
      { interval: '3', degreeNumber: 3, semitones: 4 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '6', degreeNumber: 6, semitones: 9 },
    ],
  },
  {
    id: 'minor-blues',
    name: 'Minor Blues',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '♭3', degreeNumber: 3, semitones: 3 },
      { interval: '4', degreeNumber: 4, semitones: 5 },
      { interval: '♭5', degreeNumber: 5, semitones: 6 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '♭7', degreeNumber: 7, semitones: 10 },
    ],
  },
  {
    id: 'dorian',
    name: 'Dorian',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '2', degreeNumber: 2, semitones: 2 },
      { interval: '♭3', degreeNumber: 3, semitones: 3 },
      { interval: '4', degreeNumber: 4, semitones: 5 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '6', degreeNumber: 6, semitones: 9 },
      { interval: '♭7', degreeNumber: 7, semitones: 10 },
    ],
  },
  {
    id: 'phrygian',
    name: 'Phrygian',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '♭2', degreeNumber: 2, semitones: 1 },
      { interval: '♭3', degreeNumber: 3, semitones: 3 },
      { interval: '4', degreeNumber: 4, semitones: 5 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '♭6', degreeNumber: 6, semitones: 8 },
      { interval: '♭7', degreeNumber: 7, semitones: 10 },
    ],
  },
  {
    id: 'lydian',
    name: 'Lydian',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '2', degreeNumber: 2, semitones: 2 },
      { interval: '3', degreeNumber: 3, semitones: 4 },
      { interval: '♯4', degreeNumber: 4, semitones: 6 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '6', degreeNumber: 6, semitones: 9 },
      { interval: '7', degreeNumber: 7, semitones: 11 },
    ],
  },
  {
    id: 'mixolydian',
    name: 'Mixolydian',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '2', degreeNumber: 2, semitones: 2 },
      { interval: '3', degreeNumber: 3, semitones: 4 },
      { interval: '4', degreeNumber: 4, semitones: 5 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '6', degreeNumber: 6, semitones: 9 },
      { interval: '♭7', degreeNumber: 7, semitones: 10 },
    ],
  },
  {
    id: 'locrian',
    name: 'Locrian',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '♭2', degreeNumber: 2, semitones: 1 },
      { interval: '♭3', degreeNumber: 3, semitones: 3 },
      { interval: '4', degreeNumber: 4, semitones: 5 },
      { interval: '♭5', degreeNumber: 5, semitones: 6 },
      { interval: '♭6', degreeNumber: 6, semitones: 8 },
      { interval: '♭7', degreeNumber: 7, semitones: 10 },
    ],
  },
  {
    id: 'phrygian-dominant',
    name: 'Phrygian Dominant',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '♭2', degreeNumber: 2, semitones: 1 },
      { interval: '3', degreeNumber: 3, semitones: 4 },
      { interval: '4', degreeNumber: 4, semitones: 5 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '♭6', degreeNumber: 6, semitones: 8 },
      { interval: '♭7', degreeNumber: 7, semitones: 10 },
    ],
  },
  {
    id: 'whole-tone',
    name: 'Whole-Tone',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '2', degreeNumber: 2, semitones: 2 },
      { interval: '3', degreeNumber: 3, semitones: 4 },
      { interval: '♯4', degreeNumber: 4, semitones: 6 },
      { interval: '♯5', degreeNumber: 5, semitones: 8 },
      { interval: '♭7', degreeNumber: 7, semitones: 10 },
    ],
  },
  {
    id: 'diminished-whole-half',
    name: 'Diminished (Whole-Half)',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '2', degreeNumber: 2, semitones: 2 },
      { interval: '♭3', degreeNumber: 3, semitones: 3 },
      { interval: '4', degreeNumber: 4, semitones: 5 },
      { interval: '♭5', degreeNumber: 5, semitones: 6 },
      { interval: '♭6', degreeNumber: 6, semitones: 8 },
      { interval: '6', degreeNumber: 6, semitones: 9 },
      { interval: '7', degreeNumber: 7, semitones: 11 },
    ],
  },
  {
    id: 'diminished-half-whole',
    name: 'Diminished (Half-Whole)',
    degrees: [
      { interval: '1', degreeNumber: 1, semitones: 0 },
      { interval: '♭2', degreeNumber: 2, semitones: 1 },
      { interval: '♭3', degreeNumber: 3, semitones: 3 },
      { interval: '3', degreeNumber: 3, semitones: 4 },
      { interval: '♯4', degreeNumber: 4, semitones: 6 },
      { interval: '5', degreeNumber: 5, semitones: 7 },
      { interval: '6', degreeNumber: 6, semitones: 9 },
      { interval: '♭7', degreeNumber: 7, semitones: 10 },
    ],
  },
] as const;

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;
const LETTER_SEMITONES = [0, 2, 4, 5, 7, 9, 11] as const;

const TONIC_CANDIDATES_BY_PC: Record<number, readonly string[]> = {
  0: ['C'],
  1: ['C♯', 'D♭'],
  2: ['D'],
  3: ['D♯', 'E♭'],
  4: ['E'],
  5: ['F'],
  6: ['F♯', 'G♭'],
  7: ['G'],
  8: ['G♯', 'A♭'],
  9: ['A'],
  10: ['A♯', 'B♭'],
  11: ['B'],
};

export interface ParsedNote {
  letterIndex: number;
  accidental: number;
  pitchClass: number;
  normalized: string;
}

export function mod12(n: number): number {
  return ((n % 12) + 12) % 12;
}

export function formatAccidental(accidental: number): string {
  if (accidental === 0) return '';
  if (accidental === 1) return '♯';
  if (accidental === -1) return '♭';
  if (accidental === 2) return '𝄪';
  if (accidental === -2) return '𝄫';
  return accidental > 0 ? '♯'.repeat(accidental) : '♭'.repeat(-accidental);
}

export function parseNoteName(raw: string): ParsedNote | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^([A-Ga-g])([#♯b♭𝄪𝄫]*)$/u.exec(trimmed);
  if (!match) return null;

  const letter = match[1]!.toUpperCase();
  const letterIndex = LETTERS.indexOf(letter as (typeof LETTERS)[number]);
  if (letterIndex < 0) return null;

  let accidental = 0;
  for (const ch of match[2] ?? '') {
    if (ch === '#' || ch === '♯') accidental += 1;
    else if (ch === 'b' || ch === '♭') accidental -= 1;
    else if (ch === '𝄪') accidental += 2;
    else if (ch === '𝄫') accidental -= 2;
  }

  const pitchClass = mod12(LETTER_SEMITONES[letterIndex]! + accidental);
  const normalized = `${LETTERS[letterIndex]}${formatAccidental(accidental)}`;
  return { letterIndex, accidental, pitchClass, normalized };
}

export function getScaleDefinition(scaleId: string): ScaleDefinition {
  return SCALE_DEFINITIONS.find((s) => s.id === scaleId) ?? SCALE_DEFINITIONS[0]!;
}

export interface SpelledScaleNote {
  interval: string;
  semitones: number;
  pitchClass: number;
  noteName: string;
  accidental: number;
}

export function spellScale(tonicName: string, scaleId: string): SpelledScaleNote[] {
  const tonic = parseNoteName(tonicName) ?? parseNoteName('C')!;
  const scale = getScaleDefinition(scaleId);

  return scale.degrees.map((deg) => {
    const letterIndex = (tonic.letterIndex + (deg.degreeNumber - 1)) % 7;
    const targetPc = mod12(tonic.pitchClass + deg.semitones);
    const naturalPc = LETTER_SEMITONES[letterIndex]!;
    let diff = mod12(targetPc - naturalPc);
    if (diff > 6) diff -= 12;

    const noteName = `${LETTERS[letterIndex]}${formatAccidental(diff)}`;
    return {
      interval: deg.interval,
      semitones: deg.semitones,
      pitchClass: targetPc,
      noteName,
      accidental: diff,
    };
  });
}

/**
 * Chooses the best tonic spelling for a target pitch class and scale:
 * fewest accidentals across the scale (penalizing double accidentals),
 * preferring flats when tied.
 */
export function chooseBestTonicSpelling(targetPitchClass: number, scaleId: string): string {
  const pc = mod12(targetPitchClass);
  const candidates = TONIC_CANDIDATES_BY_PC[pc] ?? ['C'];
  if (candidates.length === 1) return candidates[0]!;

  let bestTonic = candidates[0]!;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestIsFlat = bestTonic.includes('♭');

  for (const cand of candidates) {
    const spelled = spellScale(cand, scaleId);
    let accidentalCount = 0;
    let doubleAccidentals = 0;
    for (const n of spelled) {
      const absAcc = Math.abs(n.accidental);
      accidentalCount += absAcc;
      if (absAcc >= 2) doubleAccidentals += 1;
    }
    const score = accidentalCount + doubleAccidentals * 10;
    const isFlat = cand.includes('♭');

    if (score < bestScore || (score === bestScore && isFlat && !bestIsFlat)) {
      bestScore = score;
      bestTonic = cand;
      bestIsFlat = isFlat;
    }
  }

  return bestTonic;
}

export function getAllTunings(customTunings: readonly CustomTuning[] = []): TuningDefinition[] {
  const builtIns: TuningDefinition[] = BUILT_IN_TUNINGS.map((t) => {
    const parts = t.notes.split(/\s+/) as [string, string, string, string, string, string];
    return {
      id: t.id,
      name: t.name,
      notes: parts,
      writtenShift: t.writtenShift,
      isCustom: false,
    };
  });

  const customs: TuningDefinition[] = customTunings
    .filter((ct) => ct.notes.length === 6)
    .map((ct) => ({
      id: ct.id,
      name: ct.name,
      notes: ct.notes as unknown as [string, string, string, string, string, string],
      writtenShift: ct.writtenShift,
      isCustom: true,
    }));

  return [...builtIns, ...customs];
}

export function resolveTuning(
  tuningId: string | null | undefined,
  customTunings: readonly CustomTuning[] = []
): TuningDefinition {
  const all = getAllTunings(customTunings);
  return all.find((t) => t.id === tuningId) ?? all[0]!;
}

export interface FretCell {
  physicalFret: number;
  displayedFretNumber: number | null;
  behindCapo: boolean;
  inScale: boolean;
  isRoot: boolean;
  intervalLabel: string | null;
  noteLabel: string | null;
}

export interface FretboardStringRow {
  /** 1 = highest string (top row), 6 = lowest string (bottom row). */
  stringNumber: 1 | 2 | 3 | 4 | 5 | 6;
  openNoteLabel: string;
  frets: FretCell[];
}

export interface FretboardGrid {
  scale: ScaleDefinition;
  tuning: TuningDefinition;
  capo: number;
  fretCount: FretCount;
  pitchView: FretboardPitchView;
  writtenTonic: string;
  actualTonic: string;
  displayedTonic: string;
  writtenScaleNotes: string[];
  actualScaleNotes: string[];
  displayedScaleNotes: string[];
  /** Six strings ordered top-to-bottom: high string (1) first, low string (6) last. */
  strings: FretboardStringRow[];
}

export interface FretboardInput {
  writtenTonic: string;
  scaleId: string;
  tuning: TuningDefinition;
  capo: number;
  fretCount: FretCount;
  pitchView: FretboardPitchView;
}

/**
 * Computes the complete fretboard grid for either As Written or Actual Pitch view.
 *
 * actualKey = writtenKey - writtenShift + capo
 * Switching between As Written and Actual Pitch changes note names, displayed key,
 * and fret numbers, and NEVER moves which physical fret positions are highlighted.
 */
export function computeFretboardGrid(input: FretboardInput): FretboardGrid {
  const scale = getScaleDefinition(input.scaleId);
  const capo = Math.max(0, Math.min(12, Math.round(input.capo)));
  const writtenParsed = parseNoteName(input.writtenTonic) ?? parseNoteName('E')!;
  const writtenTonic = writtenParsed.normalized;

  const actualTonicPc = mod12(writtenParsed.pitchClass - input.tuning.writtenShift + capo);
  const actualTonic = chooseBestTonicSpelling(actualTonicPc, scale.id);

  const writtenSpelled = spellScale(writtenTonic, scale.id);
  const actualSpelled = spellScale(actualTonic, scale.id);
  const activeSpelled = input.pitchView === 'written' ? writtenSpelled : actualSpelled;

  const degreeBySemitone = new Map<number, SpelledScaleNote>();
  for (const note of activeSpelled) {
    degreeBySemitone.set(note.semitones, note);
  }

  // Tuning notes are stored low-to-high (index 0 = string 6, index 5 = string 1).
  // Render top-to-bottom: string 1 (index 5) down to string 6 (index 0).
  const strings: FretboardStringRow[] = [];
  for (let rowIdx = 0; rowIdx < 6; rowIdx += 1) {
    const lowToHighIdx = 5 - rowIdx;
    const stringNumber = (rowIdx + 1) as 1 | 2 | 3 | 4 | 5 | 6;
    const soundingOpenRaw = input.tuning.notes[lowToHighIdx] ?? 'E';
    const soundingOpen = parseNoteName(soundingOpenRaw) ?? parseNoteName('E')!;

    // Label for open string at the nut
    const openNoteLabel =
      input.pitchView === 'actual'
        ? soundingOpen.normalized
        : chooseBestTonicSpelling(mod12(soundingOpen.pitchClass + input.tuning.writtenShift), scale.id);

    const frets: FretCell[] = [];
    for (let physicalFret = 0; physicalFret <= input.fretCount; physicalFret += 1) {
      const behindCapo = physicalFret < capo;
      const displayedFretNumber =
        input.pitchView === 'actual'
          ? physicalFret
          : behindCapo
            ? null
            : physicalFret - capo;

      if (behindCapo) {
        frets.push({
          physicalFret,
          displayedFretNumber,
          behindCapo: true,
          inScale: false,
          isRoot: false,
          intervalLabel: null,
          noteLabel: null,
        });
        continue;
      }

      const actualPc = mod12(soundingOpen.pitchClass + physicalFret);
      const intervalFromTonic = mod12(actualPc - actualTonicPc);
      const matched = degreeBySemitone.get(intervalFromTonic) ?? null;

      frets.push({
        physicalFret,
        displayedFretNumber,
        behindCapo: false,
        inScale: matched !== null,
        isRoot: matched !== null && intervalFromTonic === 0,
        intervalLabel: matched?.interval ?? null,
        noteLabel: matched?.noteName ?? null,
      });
    }

    strings.push({
      stringNumber,
      openNoteLabel,
      frets,
    });
  }

  return {
    scale,
    tuning: input.tuning,
    capo,
    fretCount: input.fretCount,
    pitchView: input.pitchView,
    writtenTonic,
    actualTonic,
    displayedTonic: input.pitchView === 'written' ? writtenTonic : actualTonic,
    writtenScaleNotes: writtenSpelled.map((n) => n.noteName),
    actualScaleNotes: actualSpelled.map((n) => n.noteName),
    displayedScaleNotes: activeSpelled.map((n) => n.noteName),
    strings,
  };
}
