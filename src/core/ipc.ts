import { z } from 'zod';
import type {
  DocumentRecord,
  LibraryLock,
  LibraryMeta,
  LibrarySettings,
  SongRecord,
  StoredSongViewState,
} from './schemas';
import { PdfAttachmentSchema, SectionSchema, SongKeySchema, TimeSignatureSchema } from './schemas';

export interface DamagedFileReport {
  relativePath: string;
  reason: string;
}

export interface LibraryState {
  libraryPath: string;
  meta: LibraryMeta;
  settings: LibrarySettings;
  documents: DocumentRecord[];
  songs: SongRecord[];
  damagedFiles: DamagedFileReport[];
  readOnlyReason: string | null;
  songIdsWithHistory: string[];
}

export type OpenLibraryResult =
  | { status: 'opened'; state: LibraryState }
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
  tuningId: z.string().min(1).nullable().optional(),
  capo: z.number().int().min(0).max(12).default(0),
  targetBpm: z.number().int().min(20).max(300).nullable().optional(),
  timeSignature: TimeSignatureSchema.nullable().optional(),
  sections: z.array(SectionSchema).default([]),
  notes: z.string().default(''),
});
export type CreateSongInput = z.infer<typeof CreateSongInputSchema>;

export const UpdateSongInputSchema = CreateSongInputSchema.extend({
  id: z.string().min(1),
  archived: z.boolean().optional(),
});
export type UpdateSongInput = z.infer<typeof UpdateSongInputSchema>;

export interface AppConfigSnapshot {
  deviceId: string;
  libraryPath: string | null;
  theme: 'light' | 'dark';
}

export interface GuitarToolboxApi {
  getAppConfig: () => Promise<AppConfigSnapshot>;
  setTheme: (theme: 'light' | 'dark') => Promise<AppConfigSnapshot>;
  chooseLibraryFolder: () => Promise<string | null>;
  openLibrary: (libraryPath: string, options?: { force?: boolean }) => Promise<OpenLibraryResult>;
  reloadLibrary: () => Promise<OpenLibraryResult>;
  closeLibrary: () => Promise<void>;
  pickAndImportPdf: () => Promise<ImportPdfResult>;
  importPdfFromPath?: (sourceFilePath: string) => Promise<ImportPdfResult>;
  readDocumentPdfBytes: (documentId: string) => Promise<Uint8Array>;
  getDocumentPdfInfo: (documentId: string) => Promise<{ fileSize: number }>;
  readDocumentPdfRange: (documentId: string, start: number, end: number) => Promise<Uint8Array>;
  getSongViewState: (songId: string) => Promise<StoredSongViewState | null>;
  saveSongViewState: (songId: string, state: StoredSongViewState) => Promise<void>;
  isFullScreen: () => Promise<boolean>;
  setFullScreen: (enabled: boolean) => Promise<boolean>;
  onFullScreenChange: (listener: (isFullScreen: boolean) => void) => () => void;
  createSong: (input: CreateSongInput) => Promise<SongRecord>;
  updateSong: (input: UpdateSongInput) => Promise<SongRecord>;
  setSongArchived: (songId: string, archived: boolean) => Promise<SongRecord>;
  deleteSong: (songId: string) => Promise<void>;
}
