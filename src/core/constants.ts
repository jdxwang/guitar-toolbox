export const CURRENT_SCHEMA_VERSION = 1;
export const LOCK_REFRESH_INTERVAL_MS = 30_000;
export const LOCK_STALE_THRESHOLD_MS = 120_000;

// Library sidebar, in pixels. The CSS also limits it to half the window.
export const SIDEBAR_MIN_WIDTH = 260;
export const SIDEBAR_MAX_WIDTH = 600;
export const SIDEBAR_DEFAULT_WIDTH = 310;

export const TONICS = [
  'C',
  'C♯',
  'D♭',
  'D',
  'D♯',
  'E♭',
  'E',
  'F',
  'F♯',
  'G♭',
  'G',
  'G♯',
  'A♭',
  'A',
  'A♯',
  'B♭',
  'B',
] as const;

export type Tonic = (typeof TONICS)[number];

export interface ScaleMetadata {
  id: string;
  name: string;
}

export const SCALES: readonly ScaleMetadata[] = [
  { id: 'major', name: 'Major (Ionian)' },
  { id: 'natural-minor', name: 'Natural Minor (Aeolian)' },
  { id: 'harmonic-minor', name: 'Harmonic Minor' },
  { id: 'melodic-minor', name: 'Melodic Minor (ascending)' },
  { id: 'major-pentatonic', name: 'Major Pentatonic' },
  { id: 'minor-pentatonic', name: 'Minor Pentatonic' },
  { id: 'major-blues', name: 'Major Blues' },
  { id: 'minor-blues', name: 'Minor Blues' },
  { id: 'dorian', name: 'Dorian' },
  { id: 'phrygian', name: 'Phrygian' },
  { id: 'lydian', name: 'Lydian' },
  { id: 'mixolydian', name: 'Mixolydian' },
  { id: 'locrian', name: 'Locrian' },
  { id: 'phrygian-dominant', name: 'Phrygian Dominant' },
  { id: 'whole-tone', name: 'Whole-Tone' },
  { id: 'diminished-whole-half', name: 'Diminished (Whole-Half)' },
  { id: 'diminished-half-whole', name: 'Diminished (Half-Whole)' },
] as const;

export interface TuningMetadata {
  id: string;
  name: string;
  notes: string;
  writtenShift: number;
}

export const BUILT_IN_TUNINGS: readonly TuningMetadata[] = [
  { id: 'standard', name: 'Standard', notes: 'E A D G B E', writtenShift: 0 },
  { id: 'half-step-down', name: 'Half step down', notes: 'E♭ A♭ D♭ G♭ B♭ E♭', writtenShift: 1 },
  { id: 'whole-step-down', name: 'Whole step down', notes: 'D G C F A D', writtenShift: 2 },
  { id: 'drop-d', name: 'Drop D', notes: 'D A D G B E', writtenShift: 0 },
  { id: 'drop-c-sharp', name: 'Drop C♯', notes: 'C♯ G♯ C♯ F♯ A♯ D♯', writtenShift: 1 },
  { id: 'drop-c', name: 'Drop C', notes: 'C G C F A D', writtenShift: 2 },
  { id: 'dadgad', name: 'DADGAD', notes: 'D A D G A D', writtenShift: 0 },
  { id: 'open-g', name: 'Open G', notes: 'D G D G B D', writtenShift: 0 },
  { id: 'open-d', name: 'Open D', notes: 'D A D F♯ A D', writtenShift: 0 },
] as const;

export const MAX_TIME_SIGNATURE_BEATS = 24;
export const TIME_SIGNATURE_UNITS = [2, 4, 8, 16] as const;
export type TimeSignatureUnit = (typeof TIME_SIGNATURE_UNITS)[number];
