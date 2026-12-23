import { z } from 'zod';
import { CURRENT_SCHEMA_VERSION } from './constants';

const SchemaVersionSchema = z.number().int().min(1).max(CURRENT_SCHEMA_VERSION);

export const LibraryMetaSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  libraryId: z.string().min(1),
  createdAt: z.string().datetime(),
});
export type LibraryMeta = z.infer<typeof LibraryMetaSchema>;

export const CustomTuningSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  notes: z.array(z.string().min(1)).length(6),
  writtenShift: z.number().int().min(-12).max(12).default(0),
});

export const SettingsSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  customTunings: z.array(CustomTuningSchema).default([]),
  metronomePresets: z.array(z.record(z.string(), z.unknown())).default([]),
  updatedAt: z.string().datetime(),
});
export type LibrarySettings = z.infer<typeof SettingsSchema>;

export const LockSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  deviceId: z.string().min(1),
  hostname: z.string().min(1),
  platform: z.string().min(1),
  acquiredAt: z.string().datetime(),
  refreshedAt: z.string().datetime(),
});
export type LibraryLock = z.infer<typeof LockSchema>;

export const DocumentRecordSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  id: z.string().min(1),
  originalFileName: z.string().min(1),
  storedRelativePath: z.string().min(1),
  sha256: z.string().min(1),
  pageCount: z.number().int().min(1),
  importedAt: z.string().datetime(),
});
export type DocumentRecord = z.infer<typeof DocumentRecordSchema>;

export const PdfAttachmentSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal('pdf'),
    documentId: z.string().min(1),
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

export const TimeSignatureSchema = z.object({
  beats: z.number().int().min(1).max(16),
  unit: z.union([z.literal(2), z.literal(4), z.literal(8), z.literal(16)]),
});
export type TimeSignature = z.infer<typeof TimeSignatureSchema>;

export const SectionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  page: z.number().int().min(1).nullable().optional(),
  targetBpm: z.number().int().min(20).max(300).nullable().optional(),
});
export type SongSection = z.infer<typeof SectionSchema>;

export const SongRecordSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  id: z.string().min(1),
  title: z.string().min(1),
  artist: z.string().default(''),
  attachments: z.array(PdfAttachmentSchema).min(1),
  key: SongKeySchema.nullable().optional(),
  tuningId: z.string().min(1).nullable().optional(),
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
    songId: z.string().min(1),
    sectionId: z.string().min(1).nullable(),
  }),
  z.object({
    type: z.literal('exercise'),
    name: z.string().min(1),
  }),
]);

export const PracticeRecordSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  id: z.string().min(1),
  revision: z.number().int().min(1),
  deleted: z.boolean(),
  groupId: z.string().min(1),
  deviceId: z.string().min(1),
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

export const LocalConfigSchema = z.object({
  deviceId: z.string().min(1),
  libraryPath: z.string().min(1).nullable().default(null),
  theme: z.enum(['light', 'dark']).default('light'),
  volume: z.number().min(0).max(1).default(0.8),
  windowBounds: WindowBoundsSchema.optional(),
  songViewState: z.record(z.string(), SongViewStateSchema).default({}),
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
