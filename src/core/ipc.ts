import { z } from 'zod';
import { MAX_TIME_SIGNATURE_BEATS } from './constants';
import type {
  CustomTuning,
  DocumentRecord,
  FretboardDisplayOptions,
  LibraryLock,
  LibraryMeta,
  LibraryRef,
  LibrarySettings,
  MetronomePreset,
  PracticeRecord,
  SavedMetronomeSetup,
  SelectedSongRef,
  SongRecord,
  StoredSongViewState,
} from './schemas';
import type { SongSortBy } from './songFilter';
import {
  AccentSoundIdSchema,
  BeatAccentSchema,
  ClickSoundIdSchema,
  MetronomeBeatUnitSchema,
  MetronomeSubdivisionSchema,
  MutedBarsConfigSchema,
  PdfAttachmentSchema,
  PracticeActivitySchema,
  PracticeRecordSchema,
  SafeIdSchema,
  SectionSchema,
  SongKeySchema,
  SpeedTrainerConfigSchema,
  TimeSignatureSchema,
} from './schemas';
import type { RecoverySnapshot } from './practiceTracker';

export interface DamagedFileReport {
  relativePath: string;
  reason: string;
  /** Set when a whole folder could not be listed, so its files are missing from the library */
  isFolder?: boolean;
}

export interface BackupWarning {
  message: string;
  issues: DamagedFileReport[];
}

export interface LibraryState {
  libraryPath: string;
  meta: LibraryMeta;
  settings: LibrarySettings;
  settingsError: string | null;
  documents: DocumentRecord[];
  songs: SongRecord[];
  damagedFiles: DamagedFileReport[];
  backupWarning: BackupWarning | null;
  readOnlyReason: string | null;
  songIdsWithHistory: string[];
  lastPractisedBpmBySongId: Record<string, number>;
  practiceRecords: PracticeRecord[];
}

export type OpenLibraryResult =
  | { status: 'opened'; state: LibraryState }
  | { status: 'not_found'; libraryPath: string; reason: string }
  | { status: 'locked'; libraryPath: string; lock: LibraryLock }
  | { status: 'newer_schema'; libraryPath: string; foundVersion: number }
  | { status: 'inside_git_repo'; libraryPath: string; gitRoot: string }
  | { status: 'error'; message: string };

export type ImportPdfResult =
  | { status: 'imported'; document: DocumentRecord }
  | { status: 'duplicate'; existingDocument: DocumentRecord; sourceFilePath: string }
  | { status: 'cancelled' }
  | { status: 'error'; message: string };

export const CreateSongInputSchema = z.object({
  title: z.string().trim().min(1),
  artist: z.string().trim().default(''),
  attachments: z.array(PdfAttachmentSchema).min(1),
  key: SongKeySchema.nullable().optional(),
  tuningId: SafeIdSchema.nullable().optional(),
  capo: z.number().int().min(0).max(12).default(0),
  targetBpm: z.number().int().min(20).max(300).nullable().optional(),
  timeSignature: TimeSignatureSchema.nullable().optional(),
  sections: z.array(SectionSchema).default([]),
  notes: z.string().default(''),
});
export type CreateSongInput = z.infer<typeof CreateSongInputSchema>;

export const UpdateSongInputSchema = CreateSongInputSchema.extend({
  id: SafeIdSchema,
  archived: z.boolean().optional(),
});
export type UpdateSongInput = z.infer<typeof UpdateSongInputSchema>;

export const SaveCustomTuningInputSchema = z.object({
  id: SafeIdSchema.optional(),
  name: z.string().trim().min(1).max(60),
  notes: z.array(z.string().trim().min(1)).length(6),
  writtenShift: z.number().int().min(-12).max(12).default(0),
});
export type SaveCustomTuningInput = z.infer<typeof SaveCustomTuningInputSchema>;

export const SaveMetronomePresetInputSchema = z.object({
  id: SafeIdSchema.optional(),
  name: z.string().trim().min(1).max(80),
  bpm: z.number().int().min(20).max(300),
  timeSignature: TimeSignatureSchema,
  beatUnit: MetronomeBeatUnitSchema,
  accents: z.array(BeatAccentSchema).min(1).max(MAX_TIME_SIGNATURE_BEATS),
  subdivision: MetronomeSubdivisionSchema,
  countInBars: z.number().int().min(0).max(4),
  speedTrainer: SpeedTrainerConfigSchema,
  mutedBars: MutedBarsConfigSchema,
  clickSound: ClickSoundIdSchema,
  accentSound: AccentSoundIdSchema,
});
export type SaveMetronomePresetInput = z.infer<typeof SaveMetronomePresetInputSchema>;

export const BestTemposInputSchema = z.object({
  perfect: z.number().int().min(20).max(300).nullable(),
  clean: z.number().int().min(20).max(300).nullable(),
  sloppy: z.number().int().min(20).max(300).nullable(),
});

export const TempoSegmentInputSchema = z.object({
  bpm: z.number().int().min(20).max(300),
  seconds: z.number().int().min(0),
});

export const SavePracticeRecordInputSchema = z.object({
  id: SafeIdSchema.optional(),
  groupId: SafeIdSchema.optional(),
  source: z.enum(['timer', 'manual']),
  activity: PracticeActivitySchema,
  startedAt: z.string().datetime(),
  localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  activeSeconds: z.number().int().min(0),
  tempoSegments: z.array(TempoSegmentInputSchema),
  bestTempos: BestTemposInputSchema,
  comment: z.string().default(''),
});
export type SavePracticeRecordInput = z.infer<typeof SavePracticeRecordInputSchema>;

export const UpdatePracticeRecordInputSchema = SavePracticeRecordInputSchema.extend({
  id: SafeIdSchema,
  groupId: SafeIdSchema,
});
export type UpdatePracticeRecordInput = z.infer<typeof UpdatePracticeRecordInputSchema>;

export const PracticeRecordVersionSchema = PracticeRecordSchema.pick({ id: true, revision: true });
export type PracticeRecordVersion = z.infer<typeof PracticeRecordVersionSchema>;

/** Practice records held on this computer because they aren't in the library */
export interface PendingPracticeStatus {
  /** Records that are still retried */
  pendingCount: number;
  /** Records the library holds a different version of, which can only be discarded */
  conflicts: PracticeRecord[];
}

export interface SavePracticeRecordsResult extends PendingPracticeStatus {
  status: 'saved' | 'queued';
  records: PracticeRecord[];
  lastPractisedBpmBySongId?: Record<string, number>;
  songIdsWithHistory?: string[];
  errorMessage?: string;
}

export interface FlushPendingPracticeResult extends PendingPracticeStatus {
  flushedCount: number;
  practiceRecords?: PracticeRecord[];
  lastPractisedBpmBySongId?: Record<string, number>;
  songIdsWithHistory?: string[];
  errorMessage?: string;
}

export interface AppConfigSnapshot {
  appVersion: string;
  deviceId: string;
  libraryPath: string | null;
  theme: 'light' | 'dark';
  volume: number;
  startTimerWithMetronome: boolean;
  sidebarWidth: number;
  sortBy: SongSortBy;
  selectedSong: SelectedSongRef | null;
  fretboardDisplay: FretboardDisplayOptions;
  metronomeSetup: SavedMetronomeSetup | null;
}

export interface GuitarToolboxApi {
  getAppConfig: () => Promise<AppConfigSnapshot>;
  setTheme: (theme: 'light' | 'dark') => Promise<AppConfigSnapshot>;
  setVolume: (volume: number) => Promise<AppConfigSnapshot>;
  setStartTimerWithMetronome: (enabled: boolean) => Promise<AppConfigSnapshot>;
  setSidebarWidth: (width: number) => Promise<void>;
  setSortBy: (sortBy: SongSortBy) => Promise<void>;
  setSelectedSong: (selectedSong: SelectedSongRef | null) => Promise<void>;
  setFretboardDisplay: (display: FretboardDisplayOptions) => Promise<void>;
  setMetronomeSetup: (setup: SavedMetronomeSetup) => Promise<void>;
  chooseLibraryFolder: () => Promise<string | null>;
  chooseCreateLibraryFolder: () => Promise<string | null>;
  confirmLibraryFolder: (libraryPath: string) => Promise<boolean>;
  confirmCreateLibrary: (libraryPath: string) => Promise<boolean>;
  openLibrary: (
    libraryPath: string,
    options?: { force?: boolean; createIfMissing?: boolean }
  ) => Promise<OpenLibraryResult>;
  reloadLibrary: () => Promise<OpenLibraryResult>;
  closeLibrary: () => Promise<void>;
  onLibraryStateChange: (listener: (state: LibraryState) => void) => () => void;
  retryLoadSettings: () => Promise<LibraryState>;
  resetSettings: () => Promise<{ state: LibraryState; backupFileName: string | null }>;
  pickAndImportPdf: () => Promise<ImportPdfResult>;
  /** Called once a PDF has been picked and its import begins */
  onImportStarted: (listener: () => void) => () => void;
  importPdfFromPath?: (sourceFilePath: string) => Promise<ImportPdfResult>;
  getDocumentPdfInfo: (documentId: string) => Promise<{ fileSize: number }>;
  readDocumentPdfRange: (documentId: string, start: number, end: number) => Promise<Uint8Array>;
  getSongViewState: (songId: string) => Promise<StoredSongViewState | null>;
  saveSongViewState: (songId: string, state: StoredSongViewState) => Promise<void>;
  isFullScreen: () => Promise<boolean>;
  setFullScreen: (enabled: boolean) => Promise<boolean>;
  onFullScreenChange: (listener: (isFullScreen: boolean) => void) => () => void;
  /** Tells the main process to ask before closing, quitting or reloading */
  setUnsavedChanges: (hasUnsavedChanges: boolean) => Promise<void>;
  onPowerSuspend: (listener: (suspendMs: number) => void) => () => void;
  createSong: (input: CreateSongInput) => Promise<SongRecord>;
  updateSong: (input: UpdateSongInput) => Promise<SongRecord>;
  setSongArchived: (songId: string, archived: boolean) => Promise<SongRecord>;
  deleteSong: (songId: string) => Promise<void>;
  saveMetronomePreset: (input: SaveMetronomePresetInput) => Promise<MetronomePreset[]>;
  renameMetronomePreset: (presetId: string, name: string) => Promise<MetronomePreset[]>;
  deleteMetronomePreset: (presetId: string) => Promise<MetronomePreset[]>;
  saveCustomTuning: (input: SaveCustomTuningInput) => Promise<CustomTuning[]>;
  deleteCustomTuning: (tuningId: string) => Promise<CustomTuning[]>;
  savePracticeRecords: (inputs: SavePracticeRecordInput[]) => Promise<SavePracticeRecordsResult>;
  updatePracticeRecord: (input: UpdatePracticeRecordInput) => Promise<SavePracticeRecordsResult>;
  deletePracticeRecord: (recordId: string) => Promise<SavePracticeRecordsResult>;
  getPendingPracticeStatus: () => Promise<PendingPracticeStatus>;
  discardPracticeConflicts: (versions: PracticeRecordVersion[]) => Promise<PendingPracticeStatus>;
  flushPendingPractice: () => Promise<FlushPendingPracticeResult>;
  loadRecoverySnapshot: (library: LibraryRef) => Promise<RecoverySnapshot | null>;
  saveRecoverySnapshot: (snapshot: RecoverySnapshot) => Promise<void>;
  clearRecoverySnapshot: (library: LibraryRef) => Promise<void>;
  simulatePowerSuspend?: (suspendMs?: number) => Promise<void>;
  simulatePowerResume?: () => Promise<void>;
}
