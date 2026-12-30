import { z } from 'zod';
import {
  CURRENT_SCHEMA_VERSION,
  MAX_TIME_SIGNATURE_BEATS,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from './constants';

const SchemaVersionSchema = z.number().int().min(1).max(CURRENT_SCHEMA_VERSION);

export const SafeIdSchema = z
  .string()
  .regex(
    /^[A-Za-z0-9_-]{1,128}$/,
    'ID must contain only letters, digits, hyphens, and underscores (1-128 characters)'
  );

export const LibraryMetaSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  libraryId: SafeIdSchema,
  createdAt: z.string().datetime(),
});
export type LibraryMeta = z.infer<typeof LibraryMetaSchema>;

export const BackupMarkerSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  libraryId: SafeIdSchema,
  backupDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  createdAt: z.string().datetime(),
  complete: z.boolean().default(true),
});
export type BackupMarker = z.infer<typeof BackupMarkerSchema>;

export const CustomTuningSchema = z.object({
  id: SafeIdSchema,
  name: z.string().trim().min(1).max(60),
  notes: z.array(z.string().min(1)).length(6),
  writtenShift: z.number().int().min(-12).max(12).default(0),
});
export type CustomTuning = z.infer<typeof CustomTuningSchema>;

export const TimeSignatureSchema = z.object({
  beats: z.number().int().min(1).max(MAX_TIME_SIGNATURE_BEATS),
  unit: z.union([z.literal(2), z.literal(4), z.literal(8), z.literal(16)]),
});
export type TimeSignature = z.infer<typeof TimeSignatureSchema>;

export const BeatAccentSchema = z.enum(['accent', 'normal', 'silent']);
export const MetronomeBeatUnitSchema = z.enum(['bottom', 'dotted-quarter']);
export const MetronomeSubdivisionSchema = z.enum(['none', '2', '3', '4', 'swing']);
export const ClickSoundIdSchema = z.enum(['woodblock', 'click', 'beep']);
export const AccentSoundIdSchema = z.enum(['high-woodblock', 'bell', 'rim', 'high-beep']);

export const SpeedTrainerConfigSchema = z.object({
  enabled: z.boolean().default(false),
  startBpm: z.number().int().min(20).max(300).default(80),
  endBpm: z.number().int().min(20).max(300).default(120),
  stepBpm: z.number().int().min(1).max(50).default(5),
  barsPerStep: z.number().int().min(1).max(64).default(4),
  endBehavior: z.enum(['hold', 'stop']).default('hold'),
});

export const MutedBarsConfigSchema = z.object({
  enabled: z.boolean().default(false),
  playBars: z.number().int().min(1).max(32).default(2),
  muteBars: z.number().int().min(1).max(32).default(1),
});

export const MetronomePresetSchema = z.object({
  id: SafeIdSchema,
  name: z.string().trim().min(1).max(80),
  bpm: z.number().int().min(20).max(300),
  timeSignature: TimeSignatureSchema,
  beatUnit: MetronomeBeatUnitSchema.default('bottom'),
  accents: z.array(BeatAccentSchema).min(1).max(MAX_TIME_SIGNATURE_BEATS),
  subdivision: MetronomeSubdivisionSchema.default('none'),
  countInBars: z.number().int().min(0).max(4).default(0),
  speedTrainer: SpeedTrainerConfigSchema,
  mutedBars: MutedBarsConfigSchema,
  clickSound: ClickSoundIdSchema.default('woodblock'),
  accentSound: AccentSoundIdSchema.default('high-woodblock'),
});
export type MetronomePreset = z.infer<typeof MetronomePresetSchema>;

export const SettingsSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  customTunings: z.array(CustomTuningSchema).default([]),
  metronomePresets: z.array(MetronomePresetSchema).default([]),
  updatedAt: z.string().datetime(),
});
export type LibrarySettings = z.infer<typeof SettingsSchema>;

export const LockSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  deviceId: SafeIdSchema,
  hostname: z.string().min(1),
  platform: z.string().min(1),
  acquiredAt: z.string().datetime(),
  refreshedAt: z.string().datetime(),
});
export type LibraryLock = z.infer<typeof LockSchema>;

export const DocumentRecordSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  id: SafeIdSchema,
  originalFileName: z.string().min(1),
  storedRelativePath: z.string().min(1),
  sha256: z.string().min(1),
  pageCount: z.number().int().min(1),
  importedAt: z.string().datetime(),
});
export type DocumentRecord = z.infer<typeof DocumentRecordSchema>;

export const PdfAttachmentSchema = z
  .object({
    id: SafeIdSchema,
    type: z.literal('pdf'),
    documentId: SafeIdSchema,
    startPage: z.number().int().min(1),
    endPage: z.number().int().min(1),
  })
  .refine((att) => att.endPage >= att.startPage, {
    message: 'endPage must be greater than or equal to startPage',
  });
export type PdfAttachment = z.infer<typeof PdfAttachmentSchema>;

export const SongKeySchema = z.object({
  tonic: z.string().min(1),
  scaleId: z.string().min(1),
});
export type SongKey = z.infer<typeof SongKeySchema>;

export const SectionSchema = z.object({
  id: SafeIdSchema,
  name: z.string().min(1),
  page: z.number().int().min(1).nullable().optional(),
  targetBpm: z.number().int().min(20).max(300).nullable().optional(),
});
export type SongSection = z.infer<typeof SectionSchema>;

export const SongRecordSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  id: SafeIdSchema,
  title: z.string().min(1),
  artist: z.string().default(''),
  attachments: z.array(PdfAttachmentSchema).min(1),
  key: SongKeySchema.nullable().optional(),
  tuningId: SafeIdSchema.nullable().optional(),
  capo: z.number().int().min(0).max(12).default(0),
  targetBpm: z.number().int().min(20).max(300).nullable().optional(),
  timeSignature: TimeSignatureSchema.nullable().optional(),
  sections: z.array(SectionSchema).default([]),
  notes: z.string().default(''),
  archived: z.boolean().default(false),
  updatedAt: z.string().datetime(),
});
export type SongRecord = z.infer<typeof SongRecordSchema>;

export const PracticeActivitySchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('song'),
    songId: SafeIdSchema,
    sectionId: SafeIdSchema.nullable(),
  }),
  z.object({
    type: z.literal('exercise'),
    name: z.string().min(1),
  }),
]);

export const PracticeRecordSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  id: SafeIdSchema,
  revision: z.number().int().min(1),
  deleted: z.boolean(),
  groupId: SafeIdSchema,
  deviceId: SafeIdSchema,
  source: z.enum(['timer', 'manual']),
  activity: PracticeActivitySchema,
  startedAt: z.string().datetime(),
  localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  activeSeconds: z.number().int().min(0),
  tempoSegments: z.array(
    z.object({
      bpm: z.number().int().min(20).max(300),
      seconds: z.number().int().min(0),
    })
  ),
  bestTempos: z.object({
    perfect: z.number().int().min(20).max(300).nullable(),
    clean: z.number().int().min(20).max(300).nullable(),
    sloppy: z.number().int().min(20).max(300).nullable(),
  }),
  comment: z.string().default(''),
  updatedAt: z.string().datetime(),
});
export type PracticeRecord = z.infer<typeof PracticeRecordSchema>;

export const WindowBoundsSchema = z.object({
  width: z.number().int().min(800),
  height: z.number().int().min(600),
  x: z.number().int().optional(),
  y: z.number().int().optional(),
  isMaximized: z.boolean().optional(),
});

export const SongViewStateSchema = z.object({
  page: z.number().int().min(1),
  zoom: z.number().min(0.25).max(4),
  viewMode: z.enum(['single', 'two-page', 'fit-width']),
  zoomMode: z.enum(['fit-page', 'fit-width', 'custom']).default('fit-page'),
});
export type StoredSongViewState = z.infer<typeof SongViewStateSchema>;

export const PracticeDraftRecordSchema = z.object({
  id: SafeIdSchema,
  groupId: SafeIdSchema,
  activity: PracticeActivitySchema,
  startedAt: z.string().datetime(),
  localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  activeMs: z.number().min(0),
  tempoMsByBpm: z.record(z.string(), z.number().min(0)),
  tempoOrder: z.array(z.number().int().min(20).max(300)),
});

/** Identifies a library on this computer. The ID stays the same if the folder moves. */
export const LibraryRefSchema = z.object({
  libraryId: SafeIdSchema,
  libraryPath: z.string().min(1),
});
export type LibraryRef = z.infer<typeof LibraryRefSchema>;

export const RecoverySnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  // Missing in snapshots from v0.3.2 and earlier, which are matched by path instead
  libraryId: SafeIdSchema.optional(),
  libraryPath: z.string().min(1),
  savedAt: z.string().datetime(),
  groupId: SafeIdSchema,
  completedDrafts: z.array(PracticeDraftRecordSchema),
  currentDraft: PracticeDraftRecordSchema.nullable(),
});

export const SidebarWidthSchema = z.number().int().min(SIDEBAR_MIN_WIDTH).max(SIDEBAR_MAX_WIDTH);

export const SongSortBySchema = z.enum(['title', 'artist', 'lastPractised']);

export const SelectedSongRefSchema = z.object({
  libraryId: SafeIdSchema,
  songId: SafeIdSchema,
});
export type SelectedSongRef = z.infer<typeof SelectedSongRefSchema>;

export const FretCountSchema = z.union([
  z.literal(12),
  z.literal(15),
  z.literal(22),
  z.literal(24),
]);

export const FretboardWindowWidthSchema = z.union([z.literal(4), z.literal(5), z.literal(6)]);

export const DEFAULT_FRETBOARD_DISPLAY_OPTIONS = {
  fretCount: 22 as 12 | 15 | 22 | 24,
  pitchView: 'written' as 'written' | 'actual',
  labelMode: 'note' as 'note' | 'interval',
  windowEnabled: false,
  windowStart: 0,
  windowWidth: 5 as 4 | 5 | 6,
};

export const FretboardDisplayOptionsSchema = z.object({
  fretCount: FretCountSchema.catch(DEFAULT_FRETBOARD_DISPLAY_OPTIONS.fretCount),
  pitchView: z.enum(['written', 'actual']).catch(DEFAULT_FRETBOARD_DISPLAY_OPTIONS.pitchView),
  labelMode: z.enum(['note', 'interval']).catch(DEFAULT_FRETBOARD_DISPLAY_OPTIONS.labelMode),
  windowEnabled: z.boolean().catch(DEFAULT_FRETBOARD_DISPLAY_OPTIONS.windowEnabled),
  windowStart: z.number().int().min(0).max(24).catch(DEFAULT_FRETBOARD_DISPLAY_OPTIONS.windowStart),
  windowWidth: FretboardWindowWidthSchema.catch(DEFAULT_FRETBOARD_DISPLAY_OPTIONS.windowWidth),
});
export type FretboardDisplayOptions = z.infer<typeof FretboardDisplayOptionsSchema>;

const DEFAULT_SAVED_SPEED_TRAINER = {
  enabled: false,
  startBpm: 80,
  endBpm: 120,
  stepBpm: 5,
  barsPerStep: 4,
  endBehavior: 'hold' as const,
};

const DEFAULT_SAVED_MUTED_BARS = {
  enabled: false,
  playBars: 2,
  muteBars: 1,
};

export const SavedMetronomeSetupSchema = z.object({
  bpm: z.number().int().min(20).max(300).catch(120),
  timeSignature: TimeSignatureSchema.catch({ beats: 4, unit: 4 }),
  beatUnit: MetronomeBeatUnitSchema.catch('bottom'),
  accents: z
    .array(BeatAccentSchema)
    .min(1)
    .max(MAX_TIME_SIGNATURE_BEATS)
    .catch(['accent', 'normal', 'normal', 'normal']),
  subdivision: MetronomeSubdivisionSchema.catch('none'),
  countInBars: z.number().int().min(0).max(4).catch(0),
  speedTrainer: SpeedTrainerConfigSchema.catch(DEFAULT_SAVED_SPEED_TRAINER),
  mutedBars: MutedBarsConfigSchema.catch(DEFAULT_SAVED_MUTED_BARS),
  clickSound: ClickSoundIdSchema.catch('woodblock'),
  accentSound: AccentSoundIdSchema.catch('high-woodblock'),
});
export type SavedMetronomeSetup = z.infer<typeof SavedMetronomeSetupSchema>;

const ResilientSongViewStateMapSchema = z.preprocess((val) => {
  if (typeof val !== 'object' || val === null || Array.isArray(val)) {
    return {};
  }
  const cleaned: Record<string, StoredSongViewState> = {};
  for (const [key, entry] of Object.entries(val as Record<string, unknown>)) {
    const parsed = SongViewStateSchema.safeParse(entry);
    if (parsed.success) {
      cleaned[key] = parsed.data;
    }
  }
  return cleaned;
}, z.record(z.string(), SongViewStateSchema));

export const LocalConfigSchema = z.object({
  deviceId: SafeIdSchema,
  libraryPath: z.string().min(1).nullable().catch(null),
  theme: z.enum(['light', 'dark']).catch('light'),
  volume: z.number().min(0).max(1).catch(0.8),
  startTimerWithMetronome: z.boolean().catch(false),
  // Every field falls back on its own if missing or invalid, so one bad value doesn't reset the rest
  sidebarWidth: SidebarWidthSchema.catch(SIDEBAR_DEFAULT_WIDTH),
  windowBounds: WindowBoundsSchema.optional().catch(undefined),
  songViewState: ResilientSongViewStateMapSchema.catch({}),
  sortBy: SongSortBySchema.catch('title'),
  selectedSong: SelectedSongRefSchema.nullable().catch(null),
  fretboardDisplay: FretboardDisplayOptionsSchema.catch(DEFAULT_FRETBOARD_DISPLAY_OPTIONS),
  metronomeSetup: SavedMetronomeSetupSchema.nullable().catch(null),
});
export type LocalConfig = z.infer<typeof LocalConfigSchema>;

/**
 * Checks whether a parsed JSON object declares a schemaVersion newer than
 * CURRENT_SCHEMA_VERSION. Returns the version number if newer, otherwise null.
 */
export function detectNewerSchemaVersion(raw: unknown): number | null {
  if (typeof raw === 'object' && raw !== null && 'schemaVersion' in raw) {
    const ver = (raw as { schemaVersion?: unknown }).schemaVersion;
    if (typeof ver === 'number' && Number.isInteger(ver) && ver > CURRENT_SCHEMA_VERSION) {
      return ver;
    }
  }
  return null;
}
